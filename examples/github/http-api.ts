import type { CliError, CliErrorOptions, CtxFetch, ErrorCodes } from "@duyquangnvx/agentcli";
import type { Auth } from "@duyquangnvx/agentcli/auth";
import { z } from "zod";

type Json = z.output<z.ZodJSONSchema>;

export type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

interface ApiRequest<S extends z.ZodType> {
  readonly method: Method;
  readonly path: `/${string}`;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: Json;
  readonly output: S;
}

type ListRequest<S extends z.ZodArray> = Pick<ApiRequest<S>, "path" | "query" | "output"> & {
  readonly cursor?: string | undefined;
};

interface Listed<T> {
  readonly items: T;
  readonly cursor?: string;
}

/**
 * An HTTP API's client: sends a request with the signed-in token and returns the parsed body, or throws one of `HTTP_API_ERRORS`.
 * `list` GETs one page, at `cursor` when continuing, and returns the RFC 8288 `Link` header's `rel="next"` URL as `cursor`.
 */
export interface HttpApi {
  request<S extends z.ZodType>(request: ApiRequest<S>): Promise<z.output<S>>;
  list<S extends z.ZodArray>(request: ListRequest<S>): Promise<Listed<z.output<S>>>;
}

/** The Error Codes the client fails with, for a refused status, an off-origin path or Cursor, or an answer it cannot use; [docs/README.md](docs/README.md) maps each. */
export const HTTP_API_ERRORS = {
  FORBIDDEN: {
    exit: "permission",
    description: "The API refused the call (403), such as for a permission the account lacks.",
  },
  NOT_FOUND: {
    exit: "notFound",
    description: "The API has nothing at that path (404), or hides it from this account.",
  },
  REJECTED: {
    exit: "failure",
    description:
      "The API refused the request as it stands (400, 409 or 422): it is malformed, conflicts with the current state or fails the API's validation.",
  },
  OFF_ORIGIN: {
    exit: "usage",
    description:
      "The path does not start with / or resolves to another host than the API's, or the cursor is not a URL on the API's origin, so nothing was sent.",
  },
  INVALID: {
    exit: "failure",
    description:
      "The API answered with a status or body the CLI cannot use, such as a body that is not JSON.",
  },
} as const satisfies ErrorCodes;

type HttpApiCode = keyof typeof HTTP_API_ERRORS;

/** The failure an API's own quirk makes of an answer, or nothing when the shared table applies. */
export type Quirk = (response: Response) => CliError | undefined;

export interface HttpApiOptions {
  readonly apiName: string;
  readonly baseUrl: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly fetch: CtxFetch;
  readonly tokens: Pick<Auth, "token" | "rejected">;
  readonly fail: (code: HttpApiCode, message: string, options?: CliErrorOptions) => CliError;
  readonly quirk?: Quirk;
}

const BAD_REQUEST = 400;
const UNAUTHORIZED = 401;
const FORBIDDEN = 403;
const NOT_FOUND = 404;
const CONFLICT = 409;
const UNPROCESSABLE_CONTENT = 422;
const BY_STATUS: Readonly<Record<number, HttpApiCode>> = {
  [BAD_REQUEST]: "REJECTED",
  [FORBIDDEN]: "FORBIDDEN",
  [NOT_FOUND]: "NOT_FOUND",
  [CONFLICT]: "REJECTED",
  [UNPROCESSABLE_CONTENT]: "REJECTED",
};

const notJson = (error: unknown): { readonly ok: false } => {
  if (error instanceof SyntaxError) return { ok: false };
  throw error;
};

const readJson = async (
  response: Response,
): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false }> => {
  const text = await response.text();
  if (text === "") return { ok: true, value: null };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return notJson(error);
  }
};

const onOrigin = (url: URL | null, baseUrl: string): URL | undefined =>
  url?.origin === new URL(baseUrl).origin ? url : undefined;

const resolvedOn = (path: string, baseUrl: string): URL | undefined =>
  path.startsWith("/") ? onOrigin(URL.parse(path, baseUrl), baseUrl) : undefined;

/** A path on the API at `baseUrl`, checked by the rule the client sends by. */
export const pathOn = (baseUrl: string): z.ZodTemplateLiteral<`/${string}`> => {
  const expected = `must be a path on ${new URL(baseUrl).origin}, starting with a single /`;
  return z
    .templateLiteral(["/", z.string()], { error: expected })
    .refine((path) => resolvedOn(path, baseUrl) !== undefined, { error: expected });
};

const splitOutside = (text: string, separator: string): readonly string[] => {
  const parts: string[] = [];
  let start = 0;
  let inUri = false;
  let inQuote = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (inQuote) {
      if (char === "\\") at += 1;
      else if (char === '"') inQuote = false;
    } else if (inUri) {
      if (char === ">") inUri = false;
    } else if (char === "<") inUri = true;
    else if (char === '"') inQuote = true;
    else if (char === separator) {
      parts.push(text.slice(start, at));
      start = at + 1;
    }
  }
  return [...parts, text.slice(start)];
};

const unquoted = (value: string): string =>
  value.length >= 2 && value.startsWith('"') && value.endsWith('"')
    ? value.slice(1, -1).replaceAll(/\\(.)/g, "$1")
    : value;

const relationsOf = (params: readonly string[]): readonly string[] => {
  const rel = params.find((param) => param.split("=", 1)[0]?.trim().toLowerCase() === "rel");
  if (rel === undefined || !rel.includes("=")) return [];
  return unquoted(rel.slice(rel.indexOf("=") + 1).trim())
    .toLowerCase()
    .split(/\s+/);
};

type NextLink = { readonly ok: true; readonly next?: string } | { readonly ok: false };

const nextLink = (header: string): NextLink => {
  if (header.trim() === "") return { ok: true };
  const values = splitOutside(header, ",")
    .filter((value) => value.trim() !== "")
    .map((value) => splitOutside(value, ";").map((part) => part.trim()));
  if (values.some(([target = ""]) => !(target.startsWith("<") && target.endsWith(">")))) {
    return { ok: false };
  }
  const next = values.find(([, ...params]) => relationsOf(params).includes("next"))?.[0];
  return next === undefined ? { ok: true } : { ok: true, next: next.slice(1, -1) };
};

export function httpApi(options: HttpApiOptions): HttpApi {
  const { apiName, baseUrl, headers, fetch, tokens, fail, quirk } = options;

  const send = async (
    method: Method,
    url: URL,
    body: Json | undefined,
    sent: string,
  ): Promise<Response> => {
    const token = await tokens.token();
    const response = await fetch(url, {
      method,
      headers: {
        ...headers,
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.status === UNAUTHORIZED) throw await tokens.rejected(token);
    const quirky = quirk?.(response);
    if (quirky) throw quirky;
    const answered = `${apiName} answered ${sent} with ${response.status}`;
    const code = BY_STATUS[response.status];
    if (code) throw fail(code, `${answered}.`);
    if (!response.ok) throw fail("INVALID", `${answered}; expected a 2xx status.`);
    return response;
  };

  const parse = async <S extends z.ZodType>(
    response: Response,
    output: S,
    sent: string,
  ): Promise<z.output<S>> => {
    const answered = `${apiName} answered ${sent} with ${response.status}`;
    const json = await readJson(response);
    if (!json.ok) {
      throw fail(
        "INVALID",
        `${answered} and a body that is not JSON; expected JSON matching the command's output.`,
      );
    }
    const parsed = output.safeParse(json.value);
    if (!parsed.success) {
      const at = parsed.error.issues[0]?.path.map(String).join(".") ?? "";
      throw fail(
        "INVALID",
        `${answered} and JSON that does not match the command's output${at === "" ? "" : ` at ${at}`}; expected JSON matching it.`,
      );
    }
    return parsed.data;
  };

  const withQuery = (url: URL, query: Readonly<Record<string, string>> | undefined): URL => {
    const sent = new URL(url);
    for (const [key, value] of Object.entries(query ?? {})) sent.searchParams.set(key, value);
    return sent;
  };

  const pathUrl = (path: string): URL => {
    const url = resolvedOn(path, baseUrl);
    if (!url) {
      throw fail("OFF_ORIGIN", `${JSON.stringify(path)} is not a path on ${apiName}'s API.`, {
        hint: "Pass a path that starts with a single /, such as /user.",
      });
    }
    return url;
  };

  const cursorUrl = (cursor: string): URL => {
    const url = onOrigin(URL.parse(cursor), baseUrl);
    if (!url) {
      throw fail("OFF_ORIGIN", `${JSON.stringify(cursor)} is not a cursor on ${apiName}'s API.`, {
        hint: "Pass the next.cursor of the previous call, or drop --cursor to start over.",
      });
    }
    return url;
  };

  const nextOf = (response: Response, sentTo: URL, sent: string): string | undefined => {
    const link = nextLink(response.headers.get("link") ?? "");
    if (!link.ok) {
      throw fail(
        "INVALID",
        `${apiName} answered ${sent} with a Link header the CLI cannot read; expected RFC 8288 links, such as <${baseUrl}/…>; rel="next".`,
      );
    }
    if (link.next === undefined) return undefined;
    const next = onOrigin(URL.parse(link.next, sentTo.href), baseUrl);
    if (!next) {
      throw fail(
        "INVALID",
        `${apiName} answered ${sent} with a next page off its API's origin; expected a next URL on ${new URL(baseUrl).origin}.`,
      );
    }
    return next.href;
  };

  return {
    async request({ method, path, query, body, output }) {
      const sent = `${method} ${path}`;
      const response = await send(method, withQuery(pathUrl(path), query), body, sent);
      return parse(response, output, sent);
    },
    async list({ path, query, cursor, output }) {
      const url = withQuery(cursor === undefined ? pathUrl(path) : cursorUrl(cursor), query);
      const sent = `GET ${url.pathname}`;
      const response = await send("GET", url, undefined, sent);
      const next = nextOf(response, url, sent);
      const items = await parse(response, output, sent);
      return next === undefined ? { items } : { items, cursor: next };
    },
  };
}
