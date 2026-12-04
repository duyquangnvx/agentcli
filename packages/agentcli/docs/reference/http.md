---
title: http
description: Call a JSON HTTP API from commands through an API Client that sends the CLI's credentials and fails with declared Error Codes.
type: reference
version: 0.3.x
prerequisites: [index]
related: [define-resource, auth, contract]
---

# http

`httpApi(options)` from `@duyquangnvx/agentcli/http` makes an **API Client**: what a CLI calls the JSON API it wraps through. `request` sends a GET, or a write with a JSON, multipart or raw body, to a path on the API with the CLI's credentials and returns the body parsed by an output schema, or fails with an Error Code from `HTTP_ERRORS`; `find` does the same for a path that may not exist. It is a factory, not a Resource: wrap it in your own `defineResource`, which owns `uses`, any codes of your own and where the base URL comes from. This page assumes the [setup](../index.md#install).

```ts
// acme.ts
import { defineResource } from "@duyquangnvx/agentcli";
import { bearer, HTTP_ERRORS, httpApi, pathOn } from "@duyquangnvx/agentcli/http";

import { auth } from "./sign-in.ts";

const API_URL = "https://api.acme.example/v1";

export const acmePath = pathOn(API_URL).describe("A path on Acme's API, such as /projects/7");

export const acme = defineResource({
  uses: { auth },
  errors: HTTP_ERRORS,
  create: (ctx) =>
    httpApi({
      apiName: "Acme",
      baseUrl: API_URL,
      headers: { accept: "application/json" },
      fetch: ctx.fetch,
      credentials: bearer(ctx.auth),
      fail: ctx.fail,
    }),
});
```

```ts
// project-show.ts
import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

import { acme } from "./acme.ts";

const Project = z.object({ id: z.number(), name: z.string() });

export const projectShow = defineCommand({
  description: "Show a project.",
  input: z.object({ id: z.number().describe("The project's id") }),
  output: Project,
  uses: { acme },
  run: ({ id }, ctx) => ctx.acme.request({ path: `/projects/${id}`, output: Project }),
});
```

## Options

| Option | |
|---|---|
| `apiName` | The API's name in error messages, such as `Acme answered GET /projects/7 with 404.` |
| `baseUrl` | The API's URL. It may end in a path, such as `https://h/api/v1`, which every request is sent under. |
| `headers` | Headers sent with every request, such as `accept` or an API version. |
| `fetch` | The wrapping Resource's `ctx.fetch`, so timeouts, retry classes and the proxy apply. |
| `credentials` | How a request is signed: `{ headers(), rejected?(sent) }`. Optional, for a public API. |
| `fail` | The wrapping Resource's `ctx.fail`; its `errors` must hold `HTTP_ERRORS`. |
| `refine` | `async (response, body) => CliError \| undefined`, for an API that signals a failure its own way. See [Refining an error](#refining-an-error). |

## Credentials

`credentials.headers()` is called once per request, and its headers are sent after `headers`. When the API answers 401, `rejected(sent)` gets the headers that request sent and returns the error to throw; without `rejected`, a 401 fails `UNAUTHORIZED`.

- `bearer(auth)` sends the token of the [`auth`](auth.md) Resource as `Authorization: Bearer <token>`, and fails a 401 with `auth.rejected(token)`: `TOKEN_REJECTED` once a fresh token is stored, else `AUTH_REQUIRED`.
- A static key passes its own: `credentials: { headers: async () => ({ "x-api-key": ctx.env.ACME_KEY }) }`.

## A request

`request({ method?, path, query?, body?, idempotent?, output, withHeaders? })` sends `method` and returns the body parsed by `output`, or `null` when the body is empty, as for a 204.

- **`method`** is `GET`, the default, `POST`, `PATCH`, `PUT` or `DELETE`.
- **`path`** is `/${string}`, appended to the base URL's path: with `baseUrl` `https://h/api/v1`, `/games` is sent to `https://h/api/v1/games`. The URL that results must be on the base URL's origin and stay under its path. `//evil.example/x` leaves the origin and `/../x` leaves `/api/v1`, so both fail `OFF_ORIGIN` and nothing is sent. A redirect is followed by the same rule: the client re-sends an `idempotent` request to a `Location` on the API's origin and under its base path, at most 5 in a row, as when an API answers 301 for a renamed resource. It keeps the method, headers and body, but as the [Fetch standard's HTTP-redirect fetch](https://fetch.spec.whatwg.org/#http-redirect-fetch) does, a 303 to anything but a `GET`, or a 301 or 302 to a `POST`, is re-sent as a `GET` with no body and no `Content-Type`, `Content-Encoding`, `Content-Language` or `Content-Location`. Any other 3xx fails `INVALID`, so neither the credentials nor `headers` reach another host or another API on the same one.
- **`query`** values are `string`, `number`, `boolean`, an array of those, or `undefined`. An array repeats its key (`{ tag: ["a", "b"] }` sends `tag=a&tag=b`, OpenAPI's `form` style with `explode: true`), and `undefined` leaves the key out. They are appended after any query the path holds.
- **`body`**, of the exported type `RequestBody`, is one of:
  - any JSON value, sent as JSON with `content-type: application/json`;
  - a `FormData`, sent as `multipart/form-data` with the boundary `fetch` picks;
  - a `Blob`, a `File` from [`ctx.openFile`](define-command.md#the-ctx) included, sent as its bytes with its `type` as `content-type`, or `application/octet-stream` when `type` is `""`. Send bytes or a string as `new Blob([bytes], { type })`.

  The body's `content-type` replaces one in `headers` or the credentials' headers, in any case. A GET takes none, and without `body` nothing is sent and no `content-type` either, as for a `PUT` an API takes bare. A `FormData` or `Blob` is read only as it is sent, and again when a redirect re-sends it. A stream cannot be re-sent, so it is not a body here; send one through `ctx.fetch`. To upload from a write command, return the body from `plan` and send it in `apply`: a [Dry Run](define-command.md#write-and-destructive-commands) prints a `File` or a `FormData` without reading it ([ADR 0049](../../../../docs/adr/0049-an-api-client-sends-a-formdata-or-blob-body-as-it-is.md)).
- **`idempotent`** says whether the request may be re-sent when its answer is lost, such as to a dropped connection or a 502, or to the API's redirect. It defaults by method: `POST` and `PATCH` are not, the others are. A request that is not fails `UNANSWERED` (exit 1), whose hint says to check before re-running, and one that is fails `UNAVAILABLE` (exit 4, retryable), as `ctx.fetch` does ([ADR 0004](../../../../docs/adr/0004-the-rerun-is-the-retry.md)). Mark a `POST` the API makes idempotent, such as one with an idempotency key, `idempotent: true`.
- **`output`** is a zod schema. Parse an envelope such as `{ data, meta }` with it, and take what the command returns from the result.
- **`withHeaders: true`** returns `{ data, headers }` instead: `data` is the parsed body and `headers` the answer's `Headers`, for a command that reads a header, such as a [List Command](#pagination) that pages by `Link`. Without it, `request` returns the data alone.

`pathOn(baseUrl)` is a zod schema for a path given as input, such as a [Passthrough Command](#a-passthrough-command)'s: it takes exactly the paths the client would send, and its message says what a path must be, so a bad path fails `INVALID_INPUT` before anything runs.

## A path that may not exist

`find` takes what `request` takes, but `withHeaders`, and returns the body parsed by `output`, or `undefined` when the API answers 404, where `request` fails `NOT_FOUND`, so `output` must not accept `undefined`, such as `.optional()`, and the type refuses one. Every other answer fails as it does with `request`, [`refine`](#refining-an-error) included: it runs first, so a 404 that `refine` turns into an error fails with it.

```ts
run: async ({ id }, ctx) => {
  const project = await ctx.acme.find({ path: `/projects/${id}`, output: Project });
  return { exists: project !== undefined };
},
```

## Error Codes

Spread `HTTP_ERRORS` into the Resource's `errors`. The client fails with them as follows, and each code it makes from an answer, every row but `OFF_ORIGIN`, carries that answer's status in `details.status`, the last answer's after redirects:

| Answer | Code | Exit |
|---|---|---|
| 401 | `credentials.rejected(sent)`, else `UNAUTHORIZED` | 5 permission |
| 403 | `FORBIDDEN` | 5 permission |
| 404 | `NOT_FOUND`, where `find` returns `undefined` | 3 notFound |
| 400, 422 | `REJECTED` | 2 usage |
| 409 | `CONFLICT` | 1 failure |
| A path off the origin or out of the base path | `OFF_ORIGIN` | 2 usage |
| A 3xx the client does not follow: a `Location` off the API, a request that is not idempotent, a sixth redirect in a row | `INVALID`, with the `Location` in `details.location` | 1 failure |
| A 3xx without a `Location` | `INVALID` | 1 failure |
| Another status outside 2xx, a body that is not JSON, or JSON `output` rejects | `INVALID` | 1 failure |

429, 503 and other 5xx never reach the table: `ctx.fetch` fails them `UNAVAILABLE` or `UNANSWERED`, as the [Contract](contract.md#error-codes) says. An `INVALID` for a body that does not match `output` names the first place it differs, such as `at user.login`.

`details.status` lets a caller tell an `INVALID` for a 2xx body that `output` rejects, where the API took the request, from one for a status the request failed with. `details` never holds the answer's body, which only `refine` is given. An error from `credentials.rejected` or `refine` is thrown as they made it, with no `details.status` added.

A command that needs another code for one of these catches the `CliError` by its `code` and throws its own.

## Refining an error

An API that says more than its status, such as a 403 that means a spent rate limit or a body `code` naming the failure, declares one `refine(response, body)`, of the exported type `Refine`. It runs on every answer outside 2xx before the table, with `body` the response parsed as JSON, or `undefined` when it is empty or not JSON. A `CliError` it returns is thrown in place of the table's code, and `undefined` leaves the table to decide. Declare its codes in the Resource's `errors` beside `HTTP_ERRORS`:

```ts
const ApiError = z.object({ code: z.literal("QUOTA_SPENT") });

export const acme = defineResource({
  uses: { auth },
  errors: {
    ...HTTP_ERRORS,
    QUOTA_SPENT: { exit: "retryable", description: "Acme's quota for this account is spent." },
  },
  create: (ctx) =>
    httpApi({
      apiName: "Acme",
      baseUrl: API_URL,
      fetch: ctx.fetch,
      credentials: bearer(ctx.auth),
      fail: ctx.fail,
      refine: async (_response, body) =>
        ApiError.safeParse(body).success
          ? ctx.fail("QUOTA_SPENT", "Acme's quota for this account is spent.")
          : undefined,
    }),
});
```

The client has read the response's body by then, so `refine` reads `body`, not `response.text()`, and the status and headers from `response`. A 2xx answer never reaches `refine`, so its body goes to `output` as sent. A 401 goes to `credentials.rejected` first when the credentials have one, so `/auth` learns of every refused token; `refine` sees a 401 only without it. 429 and 5xx never reach the client, as the table says.

## Pagination

The client sends one request. APIs page in different ways, by an RFC 8288 `Link` header, by `page` and `totalPages` in the body, or by `offset` and `total`, so a [List Command](define-command.md) pages on top of it: it passes the page in `query` and returns `ctx.page(items, cursor)` when more remain. One that pages by a header sends `withHeaders: true` and reads its Cursor from `headers`.

A Cursor that is a URL, such as an RFC 8288 `Link` header's next URL, goes back to `request` as a path under the base URL and a query, never as a URL, so it is sent by the same rule as any path and the credentials stay on the API. Check it is on the API, take the path after the base URL's own with `pathOn`, and pass its query in `query`; a key the command sends itself, such as a page size, replaces the Cursor's:

```ts
const API = new URL(API_URL);
const API_PREFIX = API.pathname.replace(/\/$/, "");

const pageOf = (cursor: string) => {
  const url = URL.parse(cursor);
  if (url?.origin !== API.origin || !url.pathname.startsWith(`${API_PREFIX}/`)) return undefined;
  const path = acmePath.safeParse(url.pathname.slice(API_PREFIX.length));
  if (!path.success) return undefined;
  const query: Record<string, string[]> = {};
  for (const [key, value] of url.searchParams) query[key] = [...(query[key] ?? []), value];
  return { path: path.data, query };
};
```

`gh-agent issue list` in `examples/github` pages this way, with the `Link` parser in its `link.ts`.

## A Passthrough Command

A Passthrough Command sends a request the caller writes and returns the body, for an operation the CLI has no command for. It is a few lines on the client, not something the package makes:

```ts
export const apiGet = defineCommand({
  description: "Send a GET to a path on Acme's API and return the response body.",
  input: z.object({ path: acmePath }),
  positionals: ["path"],
  output: z.unknown(),
  uses: { acme },
  run: ({ path }, ctx) => ctx.acme.request({ path, output: z.unknown() }),
});
```

`examples/github` in the repository shows them: `gh-agent api get`, with a `--query` flag, and `api post|patch|put|delete`, which send a JSON body and name the path as their Target, so a Dry Run shows the call and `api delete` needs `--confirm`.
