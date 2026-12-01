import type { CliError, CliErrorOptions, CtxFetch, ErrorCodes } from "@duyquangnvx/agentcli";
import type { Auth } from "@duyquangnvx/agentcli/auth";
import { z } from "zod";

type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

export type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

interface ApiRequest<S extends z.ZodType> {
  readonly method: Method;
  readonly path: `/${string}`;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: Json;
  readonly output: S;
}

interface ListRequest<S extends z.ZodArray> {
  readonly path: `/${string}`;
  readonly query?: Readonly<Record<string, string>>;
  readonly cursor?: string | undefined;
  readonly output: S;
}

interface Listed<T> {
  readonly items: T;
  readonly cursor?: string;
}

/**
 * An HTTP API's client: sends a request with the signed-in token and returns the parsed body, or throws a declared Error Code.
 * `list` GETs one page at `path`, or at `cursor` when continuing, with `query` set on either, and returns the items with
 * the `rel="next"` URL of the RFC 8288 `Link` header as `cursor` when there is one; a `cursor` that is not an absolute URL
 * on the API's origin fails `OFF_ORIGIN` before anything is sent.
 */
export interface HttpApi {
  request<S extends z.ZodType>(request: ApiRequest<S>): Promise<z.output<S>>;
  list<S extends z.ZodArray>(request: ListRequest<S>): Promise<Listed<z.output<S>>>;
}

/** The Error Codes every RFC 9110 status maps to; 429 and 5xx never get here, since `ctx.fetch` fails them `UNAVAILABLE` or `UNANSWERED`. */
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
      "The API refused the request as it stands (409 or 422): it conflicts with the current state or fails the API's validation.",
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

const UNAUTHORIZED = 401;
const BY_STATUS: Readonly<Record<number, HttpApiCode>> = {
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "REJECTED",
  422: "REJECTED",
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

/** A path on the API at `baseUrl`: it starts with `/` and resolves to the API's own origin, so the token goes nowhere else. */
export const pathOn = (baseUrl: string): z.ZodTemplateLiteral<`/${string}`> =>
  z.templateLiteral(["/", z.string()]).refine((path) => resolvedOn(path, baseUrl) !== undefined, {
    message: `must be a path on ${new URL(baseUrl).origin}, starting with a single /`,
  });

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
    const answered = `${apiName} answered ${sent} with ${response.status}.`;
    const code = BY_STATUS[response.status];
    if (code) throw fail(code, answered);
    if (!response.ok) throw fail("INVALID", answered);
    return response;
  };

  const parse = async <S extends z.ZodType>(
    response: Response,
    output: S,
    sent: string,
  ): Promise<z.output<S>> => {
    const json = await readJson(response);
    const parsed = json.ok ? output.safeParse(json.value) : undefined;
    if (!parsed?.success) {
      throw fail("INVALID", `${apiName} answered ${sent} with a body the CLI cannot use.`);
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
      throw fail("INVALID", `${apiName} answered ${sent} with a Link header the CLI cannot read.`);
    }
    if (link.next === undefined) return undefined;
    const next = onOrigin(URL.parse(link.next, sentTo.href), baseUrl);
    if (!next) {
      throw fail("INVALID", `${apiName} answered ${sent} with a next page off its API's origin.`);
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
