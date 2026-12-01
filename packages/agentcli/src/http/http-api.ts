import { z } from "zod";

import type { CliError, CliErrorOptions, CtxFetch, ErrorCodeDef } from "../index.ts";
import { jsonOrUndefined, type Parsed, parseJson } from "../internal/json.ts";
import { apiUrlOf, baseOf, resolvedOn } from "./path.ts";

export type HttpCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "REJECTED"
  | "CONFLICT"
  | "OFF_ORIGIN"
  | "INVALID";

/** The Error Codes an API Client fails with; a Resource that wraps one declares them in its `errors`. */
export const HTTP_ERRORS: Readonly<Record<HttpCode, ErrorCodeDef>> = {
  UNAUTHORIZED: {
    exit: "permission",
    description:
      "The API refused the CLI's credentials (401), such as an API key it does not take.",
  },
  FORBIDDEN: {
    exit: "permission",
    description: "The API refused the call (403), such as for a permission the account lacks.",
  },
  NOT_FOUND: {
    exit: "notFound",
    description: "The API has nothing at that path (404), or hides it from this account.",
  },
  REJECTED: {
    exit: "usage",
    description:
      "The API refused the request as malformed or failing its validation (400 or 422), so the caller changes the request.",
  },
  CONFLICT: {
    exit: "failure",
    description:
      "The request conflicts with the current state of what it names (409), such as one that already exists.",
  },
  OFF_ORIGIN: {
    exit: "usage",
    description:
      "The path does not start with /, or resolves off the API's origin or out of its base path, so nothing was sent.",
  },
  INVALID: {
    exit: "failure",
    description:
      "The API answered with a status or body the CLI cannot use, such as a body that is not JSON.",
  },
};

/** A query value: an array repeats its key, as OpenAPI's `form` style with `explode: true`, and `undefined` leaves the key out. */
export type QueryValue =
  | string
  | number
  | boolean
  | readonly (string | number | boolean)[]
  | undefined;

export type Query = Readonly<Record<string, QueryValue>>;

/** How an API Client signs a request: `headers()` is called once per request, and `rejected(sent)`, given those headers, makes the error for a 401 to them; without it a 401 fails `UNAUTHORIZED`. */
export interface Credentials {
  headers(): Promise<Readonly<Record<string, string>>>;
  rejected?(sent: Readonly<Record<string, string>>): Promise<CliError>;
}

/**
 * An API Client's options: `baseUrl` may end in a path, such as `https://h/api/v1`, which every path is sent under.
 * `fail` is the wrapping Resource's `ctx.fail`. `refine` gets an answer outside 2xx and its body parsed as JSON, `undefined` when empty or not JSON,
 * and may return the API's own failure in place of the status table's; a 401 goes to `credentials.rejected` first when there is one.
 */
export interface HttpApiOptions {
  readonly apiName: string;
  readonly baseUrl: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch: CtxFetch;
  readonly credentials?: Credentials;
  readonly fail: (code: HttpCode, message: string, options?: CliErrorOptions) => CliError;
  readonly refine?: (response: Response, body: unknown) => Promise<CliError | undefined>;
}

export interface ApiRequest<S extends z.ZodType> {
  readonly path: `/${string}`;
  readonly query?: Query;
  readonly output: S;
}

/** An API Client: `request` GETs `path`, with `query` appended, and returns the body parsed by `output`, `null` for an empty one, or throws an Error Code of `HTTP_ERRORS`. */
export interface HttpApi {
  request<S extends z.ZodType>(request: ApiRequest<S>): Promise<z.output<S>>;
}

const BAD_REQUEST = 400;
const UNAUTHORIZED = 401;
const FORBIDDEN = 403;
const NOT_FOUND = 404;
const CONFLICT = 409;
const UNPROCESSABLE_CONTENT = 422;
const BY_STATUS: Readonly<Record<number, HttpCode>> = {
  [BAD_REQUEST]: "REJECTED",
  [UNAUTHORIZED]: "UNAUTHORIZED",
  [FORBIDDEN]: "FORBIDDEN",
  [NOT_FOUND]: "NOT_FOUND",
  [CONFLICT]: "CONFLICT",
  [UNPROCESSABLE_CONTENT]: "REJECTED",
};

const withQuery = (url: URL, query: Query): URL => {
  const sent = new URL(url);
  for (const [key, value] of Object.entries(query)) {
    const values = Array.isArray(value) ? value : [value];
    for (const each of values) if (each !== undefined) sent.searchParams.append(key, String(each));
  }
  return sent;
};

const bodyOf = (text: string): Parsed =>
  text === "" ? { kind: "json", value: null } : parseJson(text);

/** The API Client for the JSON API at `baseUrl`, sending through `fetch`, the wrapping Resource's `ctx.fetch`; see docs/reference/http.md. */
export function httpApi(options: HttpApiOptions): HttpApi {
  const { apiName, baseUrl, headers = {}, fetch, credentials, fail, refine } = options;

  const base = baseOf(baseUrl);

  const urlOf = (path: string): URL => {
    const url = resolvedOn(path, base);
    if (!url) {
      throw fail(
        "OFF_ORIGIN",
        `${JSON.stringify(path)} is not a path on ${apiName}'s API at ${apiUrlOf(base)}.`,
        { hint: "Pass a path that starts with a single / and stays under the API's base path." },
      );
    }
    return url;
  };

  const send = async (url: URL, sent: string): Promise<Response> => {
    const signed = (await credentials?.headers()) ?? {};
    const response = await fetch(url, { method: "GET", headers: { ...headers, ...signed } });
    if (response.status === UNAUTHORIZED && credentials?.rejected) {
      throw await credentials.rejected(signed);
    }
    if (!response.ok && refine) {
      const refined = await refine(response, jsonOrUndefined(await response.text()));
      if (refined) throw refined;
    }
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
    const json = bodyOf(await response.text());
    if (json.kind === "not-json") {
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

  return {
    async request({ path, query = {}, output }) {
      const sent = `GET ${path}`;
      const response = await send(withQuery(urlOf(path), query), sent);
      return parse(response, output, sent);
    },
  };
}
