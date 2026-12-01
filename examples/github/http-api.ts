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

/** An HTTP API's client: sends a request with the signed-in token and returns the parsed body, or throws a declared Error Code. */
export interface HttpApi {
  request<S extends z.ZodType>(request: ApiRequest<S>): Promise<z.output<S>>;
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
      "The path does not start with / or resolves to another host than the API's, so nothing was sent.",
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

const resolvedOn = (path: string, baseUrl: string): URL | undefined => {
  const url = URL.parse(path, baseUrl);
  return path.startsWith("/") && url?.origin === new URL(baseUrl).origin ? url : undefined;
};

/** A path on the API at `baseUrl`: it starts with `/` and resolves to the API's own origin, so the token goes nowhere else. */
export const pathOn = (baseUrl: string): z.ZodTemplateLiteral<`/${string}`> =>
  z.templateLiteral(["/", z.string()]).refine((path) => resolvedOn(path, baseUrl) !== undefined, {
    message: `must be a path on ${new URL(baseUrl).origin}, starting with a single /`,
  });

export function httpApi(options: HttpApiOptions): HttpApi {
  const { apiName, baseUrl, headers, fetch, tokens, fail, quirk } = options;
  return {
    async request({ method, path, query, body, output }) {
      const url = resolvedOn(path, baseUrl);
      if (!url) {
        throw fail("OFF_ORIGIN", `${JSON.stringify(path)} is not a path on ${apiName}'s API.`, {
          hint: "Pass a path that starts with a single /, such as /user.",
        });
      }
      for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
      const sent = `${method} ${path}`;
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
      const json = await readJson(response);
      const parsed = json.ok ? output.safeParse(json.value) : undefined;
      if (!parsed?.success) {
        throw fail("INVALID", `${apiName} answered ${sent} with a body the CLI cannot use.`);
      }
      return parsed.data;
    },
  };
}
