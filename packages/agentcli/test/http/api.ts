import { z } from "zod";

import { HTTP_ERRORS, httpApi, type HttpApiOptions, type Query } from "../../src/http/index.ts";
import {
  type CliError,
  createCli,
  defineCommand,
  defineResource,
  type ErrorCodes,
} from "../../src/index.ts";
import { urlOf } from "../fetch-input.ts";

interface Answer {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

interface Sent {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
}

const OK = 200;

/** A server that records each request and answers the scripted answers in order, then 200 with `{}`. */
export const fakeApi = () => {
  const sent: Sent[] = [];
  const answers: Answer[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    sent.push({
      url: urlOf(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
    });
    const { status, headers, body = "{}" } = answers.shift() ?? { status: OK };
    return new Response(body, { status, ...(headers ? { headers } : {}) });
  };
  return { fetch, sent, answer: (...next: Answer[]) => answers.push(...next) };
};

const API_ERRORS = {
  ...HTTP_ERRORS,
  TOKEN_REJECTED: {
    exit: "retryable",
    description: "The API refused the token; a fresh one is stored.",
  },
} as const satisfies ErrorCodes;

type Fail = (code: keyof typeof API_ERRORS, message: string) => CliError;

type ClientOptions = Partial<Omit<HttpApiOptions, "fetch" | "fail">>;

interface Call {
  readonly query?: Query;
  readonly output?: z.ZodType;
}

/**
 * A CLI whose `get` command GETs its path with `call`'s query and output through an API Client built from `options`,
 * and whose `find` command GETs it through `find`, returning `{ found: false }` for a 404.
 */
export const cliOn = (
  options: ClientOptions | ((fail: Fail) => ClientOptions) = {},
  call: Call = {},
) => {
  const api = defineResource({
    errors: API_ERRORS,
    create: (ctx) =>
      httpApi({
        apiName: "Acme",
        baseUrl: "https://api.example.com",
        ...(typeof options === "function" ? options(ctx.fail) : options),
        fetch: ctx.fetch,
        fail: ctx.fail,
      }),
  });
  const get = defineCommand({
    description: "GET a path on Acme's API.",
    input: z.object({ path: z.templateLiteral(["/", z.string()]).describe("The path") }),
    positionals: ["path"],
    output: z.unknown(),
    uses: { api },
    run: ({ path }, ctx) =>
      ctx.api.request({
        path,
        ...(call.query ? { query: call.query } : {}),
        output: call.output ?? z.unknown(),
      }),
  });
  const find = defineCommand({
    description: "GET a path on Acme's API that may not exist.",
    input: z.object({ path: z.templateLiteral(["/", z.string()]).describe("The path") }),
    positionals: ["path"],
    output: z.object({ found: z.boolean(), body: z.unknown().optional() }),
    uses: { api },
    run: async ({ path }, ctx) => {
      const body: unknown = await ctx.api.find({ path, output: call.output ?? z.unknown() });
      return body === undefined ? { found: false } : { found: true, body };
    },
  });
  return createCli({ name: "acme", version: "1.0.0", commands: { get, find } });
};
