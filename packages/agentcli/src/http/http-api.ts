import { z } from "zod";

import type { CliError, CliErrorOptions, CtxFetch } from "../index.ts";
import { jsonOrUndefined, type Parsed, parseJson } from "../internal/json.ts";
import { idempotentOf } from "../internal/methods.ts";
import { apiUrlOf, baseOf, isOn, resolvedOn } from "./path.ts";

/** The Error Codes an API Client fails with; a Resource that wraps one declares them in its `errors`. */
export const HTTP_ERRORS = {
  UNAUTHORIZED: {
    exit: "permission",
    description:
      "The API refused the CLI's credentials (401), such as an API key it does not take; details.status is 401.",
  },
  FORBIDDEN: {
    exit: "permission",
    description:
      "The API refused the call (403), such as for a permission the account lacks; details.status is 403.",
  },
  NOT_FOUND: {
    exit: "notFound",
    description:
      "The API has nothing at that path (404), or hides it from this account; details.status is 404.",
  },
  REJECTED: {
    exit: "usage",
    description:
      "The API refused the request as malformed or failing its validation (400 or 422), so the caller changes the request; details.status says which.",
  },
  CONFLICT: {
    exit: "failure",
    description:
      "The request conflicts with the current state of what it names (409), such as one that already exists; details.status is 409.",
  },
  OFF_ORIGIN: {
    exit: "usage",
    description:
      "The path does not start with /, or resolves off the API's origin or out of its base path, so nothing was sent.",
  },
  INVALID: {
    exit: "failure",
    description:
      "The API answered with a status or body the CLI cannot use, such as a body that is not JSON; details.status is the status it answered, a 2xx when only the body was unusable, and details.location the Location of a redirect not followed.",
  },
} as const;

export type HttpCode = keyof typeof HTTP_ERRORS;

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

/** Turns an answer outside 2xx and its body, parsed as JSON or `undefined`, into the API's own failure, or `undefined` to leave it to the status table. */
export type Refine = (response: Response, body: unknown) => Promise<CliError | undefined>;

/**
 * An API Client's options: `baseUrl` may end in a path, such as `https://h/api/v1`, which every path is sent under.
 * `fail` is the wrapping Resource's `ctx.fail`; see docs/reference/http.md.
 */
export interface HttpApiOptions {
  readonly apiName: string;
  readonly baseUrl: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch: CtxFetch;
  readonly credentials?: Credentials;
  readonly fail: (code: HttpCode, message: string, options?: CliErrorOptions) => CliError;
  readonly refine?: Refine;
}

export type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export type Json = z.output<z.ZodJSONSchema>;

export type RequestBody = Json | FormData | Blob;

type Sending =
  | { readonly method?: "GET"; readonly body?: never }
  | { readonly method: Exclude<Method, "GET">; readonly body?: RequestBody };

/** `body` is sent as JSON, or as it is when a `FormData` or `Blob`; `idempotent` tells `ctx.fetch` whether a lost answer may be re-sent, by default as `ctx.fetch` decides by method. */
export type ApiRequest<S extends z.ZodType> = Sending & {
  readonly path: `/${string}`;
  readonly query?: Query;
  readonly idempotent?: boolean;
  readonly output: S;
};

/** An answer's body, parsed by `output`, beside the answer's headers. */
export interface WithHeaders<T> {
  readonly data: T;
  readonly headers: Headers;
}

/**
 * An API Client: `request` sends `method`, GET by default, to `path` with `query` appended, and returns the body parsed by `output`, `null` for an empty one, or throws an Error Code of `HTTP_ERRORS`.
 * With `withHeaders: true` it returns `{ data, headers }` instead.
 * `find` sends the same request and returns `undefined` for a 404, where `request` fails `NOT_FOUND`.
 */
export interface HttpApi {
  request<S extends z.ZodType>(
    request: ApiRequest<S> & { readonly withHeaders?: false },
  ): Promise<z.output<S>>;
  request<S extends z.ZodType>(
    request: ApiRequest<S> & { readonly withHeaders: true },
  ): Promise<WithHeaders<z.output<S>>>;
  find<S extends z.ZodType<Present>>(request: ApiRequest<S>): Promise<z.output<S> | undefined>;
}

type Present = {} | null;

const BAD_REQUEST = 400;
const UNAUTHORIZED = 401;
const FORBIDDEN = 403;
const NOT_FOUND = 404;
const CONFLICT = 409;
const UNPROCESSABLE_CONTENT = 422;
const REDIRECTION = 300;
const isRedirect = (status: number): boolean => status >= REDIRECTION && status < BAD_REQUEST;
const BY_STATUS: Readonly<Record<number, HttpCode>> = {
  [BAD_REQUEST]: "REJECTED",
  [UNAUTHORIZED]: "UNAUTHORIZED",
  [FORBIDDEN]: "FORBIDDEN",
  [NOT_FOUND]: "NOT_FOUND",
  [CONFLICT]: "CONFLICT",
  [UNPROCESSABLE_CONTENT]: "REJECTED",
};

interface Answer {
  readonly response: Response;
  readonly answered: string;
  readonly unfollowed: string;
}

type Hop =
  | { readonly kind: "follow"; readonly url: URL }
  | { readonly kind: "stop"; readonly why: string };

const MAX_REDIRECTS = 5;

interface Resend {
  readonly method: Method;
  readonly headers: Headers;
  readonly body?: Sendable;
  readonly idempotent?: boolean;
}

const MOVED_PERMANENTLY = 301;
const FOUND = 302;
const SEE_OTHER = 303;
const REQUEST_BODY_HEADERS = [
  "content-encoding",
  "content-language",
  "content-location",
  "content-type",
] as const;

const resentAsFetchDoes = (status: number, resend: Resend): Resend => {
  const toGet =
    ((status === MOVED_PERMANENTLY || status === FOUND) && resend.method === "POST") ||
    (status === SEE_OTHER && resend.method !== "GET");
  if (!toGet) return resend;
  const headers = new Headers(resend.headers);
  for (const name of REQUEST_BODY_HEADERS) headers.delete(name);
  return { method: "GET", headers };
};

type Sendable = string | FormData | Blob;

type Encoded =
  | { readonly kind: "typed"; readonly body: string | Blob; readonly type: string }
  | { readonly kind: "multipart"; readonly body: FormData };

const UNKNOWN_TYPE = "application/octet-stream";

const encoded = (body: RequestBody): Encoded => {
  if (body instanceof FormData) return { kind: "multipart", body };
  if (body instanceof Blob) {
    return { kind: "typed", body, type: body.type === "" ? UNKNOWN_TYPE : body.type };
  }
  return { kind: "typed", body: JSON.stringify(body), type: "application/json" };
};

const withBodyType = (headers: Headers, sending: Encoded): Headers => {
  const sent = new Headers(headers);
  if (sending.kind === "multipart") sent.delete("content-type");
  else sent.set("content-type", sending.type);
  return sent;
};

const mergedHeaders = (...layers: readonly Readonly<Record<string, string>>[]): Headers => {
  const merged = new Headers();
  for (const layer of layers)
    for (const [name, value] of Object.entries(layer)) merged.set(name, value);
  return merged;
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

  const unusable = ({ response, answered, unfollowed }: Answer): CliError => {
    const details = { status: response.status };
    const location = response.headers.get("location");
    if (isRedirect(response.status) && location !== null) {
      return fail("INVALID", `${answered} to ${location}; expected a 2xx status, ${unfollowed}.`, {
        details: { location, ...details },
      });
    }
    const code = BY_STATUS[response.status];
    return code
      ? fail(code, `${answered}.`, { details })
      : fail("INVALID", `${answered}; expected a 2xx status.`, { details });
  };

  const hopFrom = (response: Response, url: URL, resend: Resend, hops: number): Hop => {
    const location = response.headers.get("location");
    if (!isRedirect(response.status) || location === null) return { kind: "stop", why: "" };
    if (!idempotentOf(resend.method, resend.idempotent)) {
      return {
        kind: "stop",
        why: "as the client follows a redirect only for an idempotent request",
      };
    }
    const next = URL.parse(location, url.href);
    if (!next || !isOn(next, base)) {
      return {
        kind: "stop",
        why: `as the client follows a redirect only to a path under ${apiUrlOf(base)}`,
      };
    }
    if (hops === MAX_REDIRECTS) {
      return { kind: "stop", why: `as the client follows at most ${MAX_REDIRECTS} redirects` };
    }
    return { kind: "follow", url: next };
  };

  const send = async ({
    path,
    query = {},
    method = "GET",
    body,
    idempotent,
  }: ApiRequest<z.ZodType>): Promise<Answer> => {
    let url = withQuery(urlOf(path), query);
    const signed = (await credentials?.headers()) ?? {};
    const sending = body === undefined ? undefined : encoded(body);
    const merged = mergedHeaders(headers, signed);
    let resend: Resend = {
      method,
      headers: sending === undefined ? merged : withBodyType(merged, sending),
      ...(sending === undefined ? {} : { body: sending.body }),
      ...(idempotent === undefined ? {} : { idempotent }),
    };
    let response = await fetch(url, { ...resend, redirect: "manual" });
    let hop = hopFrom(response, url, resend, 0);
    for (let hops = 1; hop.kind === "follow"; hops += 1) {
      url = hop.url;
      resend = resentAsFetchDoes(response.status, resend);
      response = await fetch(url, { ...resend, redirect: "manual" });
      hop = hopFrom(response, url, resend, hops);
    }
    const answer = {
      response,
      answered: `${apiName} answered ${method} ${path} with ${response.status}`,
      unfollowed: hop.why,
    };
    if (response.ok) return answer;
    const errorBody = jsonOrUndefined(await response.text());
    if (response.status === UNAUTHORIZED && credentials?.rejected) {
      throw await credentials.rejected(signed);
    }
    const refined = await refine?.(response, errorBody);
    if (refined) throw refined;
    return answer;
  };

  const parse = async <S extends z.ZodType>(
    { response, answered }: Answer,
    output: S,
  ): Promise<z.output<S>> => {
    const details = { status: response.status };
    const json = bodyOf(await response.text());
    if (json.kind === "not-json") {
      throw fail(
        "INVALID",
        `${answered} and a body that is not JSON; expected JSON matching the command's output.`,
        { details },
      );
    }
    const parsed = output.safeParse(json.value);
    if (!parsed.success) {
      const at = parsed.error.issues[0]?.path.map(String).join(".") ?? "";
      throw fail(
        "INVALID",
        `${answered} and JSON that does not match the command's output${at === "" ? "" : ` at ${at}`}; expected JSON matching it.`,
        { details },
      );
    }
    return parsed.data;
  };

  async function request<S extends z.ZodType>(
    request: ApiRequest<S> & { readonly withHeaders?: false },
  ): Promise<z.output<S>>;
  async function request<S extends z.ZodType>(
    request: ApiRequest<S> & { readonly withHeaders: true },
  ): Promise<WithHeaders<z.output<S>>>;
  async function request<S extends z.ZodType>(
    request: ApiRequest<S> & { readonly withHeaders?: boolean },
  ): Promise<z.output<S> | WithHeaders<z.output<S>>> {
    const answer = await send(request);
    if (!answer.response.ok) throw unusable(answer);
    const data = await parse(answer, request.output);
    return request.withHeaders ? { data, headers: answer.response.headers } : data;
  }

  return {
    request,
    find: async (request) => {
      const answer = await send(request);
      if (answer.response.status === NOT_FOUND) return undefined;
      if (!answer.response.ok) throw unusable(answer);
      return parse(answer, request.output);
    },
  };
}
