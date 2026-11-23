# Call an API

Send every request through `ctx.fetch`, the platform `fetch` with a deadline that sends each request once. What the server answers below 500, other than 429, comes back as a `Response` for the command to read; anything else fails the call with an Error Code that tells the caller whether running it again is safe. What a caller gets back, the output contract and the exit codes, is in the [README](../../README.md#what-the-calling-agent-gets).

## Read a resource

```ts
import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const API = "https://tracker.example.com/api";

const env = z.object({
  TRACKER_TOKEN: z.string().describe("API token from tracker.example.com/settings/tokens"),
});

const Issue = z.object({ id: z.number(), title: z.string(), state: z.enum(["open", "closed"]) });

export const show = defineCommand({
  description: "Show one issue by its id.",
  input: z.object({ id: z.number().int().describe("The issue's id") }),
  output: Issue,
  positionals: ["id"],
  examples: [{ input: { id: 42 } }],
  env,
  errors: {
    NOT_FOUND: { exit: "notFound", description: "No issue has that id." },
    TOKEN_REJECTED: { exit: "permission", description: "The API rejected TRACKER_TOKEN." },
    API_REJECTED: { exit: "failure", description: "The API refused the request." },
  },
  async run({ id }, ctx) {
    const response = await ctx.fetch(`${API}/issues/${id}`, {
      headers: { authorization: `Bearer ${ctx.env.TRACKER_TOKEN}` },
      timeoutMs: 10_000,
    });
    if (response.status === 404) {
      throw ctx.fail("NOT_FOUND", `No issue #${id}.`, {
        hint: "Run `tracker issue list` to see issue ids.",
      });
    }
    if (response.status === 401 || response.status === 403) {
      throw ctx.fail("TOKEN_REJECTED", `The API answered ${response.status} to TRACKER_TOKEN.`, {
        hint: "Set TRACKER_TOKEN to a valid token, in the environment or in ~/.config/tracker/.env.",
      });
    }
    if (!response.ok) {
      throw ctx.fail("API_REJECTED", `The API answered ${response.status}.`, {
        details: { status: response.status },
      });
    }
    return Issue.parse(await response.json());
  },
});
```

- **`ctx.fetch`** takes a URL, as a `string` or `URL`, and the `RequestInit` that `fetch` takes, except `signal`, plus **`timeoutMs`**: the deadline for the whole exchange, reading the body included, 30 000 ms by default. A request body adds time to it in proportion to its size, so a large upload is not cut off. The `Response` arrives with its body already read, so `response.json()` cannot stall.
- **A 4xx comes back as a `Response`**, because only the command knows what a 404 means for it. Map each status a caller can act on to an Error Code of its own, declared in `errors` with its Exit Class, and give it a `hint` that says what to do next. Put the status of anything unexpected in `details`, not the body: an API may echo the request back, query and token included.
- **The token is an `env` variable**, never an input field: `createCli` rejects an input field named like a credential. `main()` also reads a declared variable from `$XDG_CONFIG_HOME/<cli>/.env`, else `~/.config/<cli>/.env`, so an operator writes `TRACKER_TOKEN=…` there once and every agent session finds it; a variable set in the environment wins. A missing one fails as `MISSING_ENV` before `run`, and its hint names the file. See [ADR 0005](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0005-env-file-under-the-environment.md).

## When the server does not answer

`ctx.fetch` never resends a request, so do not wrap it in a retry loop. What the server did not answer fails the call, by method:

| What happened | GET, HEAD, OPTIONS, TRACE, PUT, DELETE | POST, PATCH |
| --- | --- | --- |
| No connection opened, or the server answered 429 or 503 | `UNAVAILABLE` | `UNAVAILABLE` |
| The deadline passed, the connection dropped, or another 5xx | `UNAVAILABLE` | `UNANSWERED` |
| The server's certificate or TLS handshake failed | `CONNECTION_NOT_SECURE` | `CONNECTION_NOT_SECURE` |

- **A 429, 503 or other 5xx is judged from its status and headers** as soon as they arrive; its body is dropped unread, so a body that stalls cannot turn a refusal into an `UNANSWERED`.
- **`CONNECTION_NOT_SECURE`** exits 1 with `retryable: false`: the connection failed before the request was written, so nothing was applied, but re-running fails the same way until the certificate verifies or the machine trusts its CA.
- **`UNAVAILABLE`** exits 4 with `retryable: true`: the request cannot have been applied, or its method is idempotent, so the caller re-runs the same command later. When the server sent `Retry-After`, `details.retryAt` and the hint name the time to wait for.
- **`UNANSWERED`** exits 1 with `retryable: false`. It is an **Unanswered Request**: the write may have been applied, and re-running it may apply it twice. Its hint tells the caller to check before re-running, so give a write command a read command the caller can check with.
- A 5xx body is discarded, and both errors name the method, origin and path, never the query, which may carry a token. See [ADR 0004](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0004-the-rerun-is-the-retry.md).

## Follow a redirect after a write

A GET, HEAD, OPTIONS, TRACE, PUT or DELETE follows redirects as `fetch` does, and the `Response` keeps the final `url` and `redirected: true`. A POST or PATCH never follows one: following could resend the write, or report a failure on the next hop as safe to re-run when the write was already applied. The 3xx comes back to the command with its `Location` header, and the command decides. After a `303 See Other`, read the result with a GET:

```ts
const location = created.status === 303 ? created.headers.get("location") : null;
const response = location ? await ctx.fetch(new URL(location, created.url)) : created;
```

`created` is the POST's `Response`. Add the `authorization` header to the GET only when the new URL has the API's origin, so a redirect elsewhere never receives the token.

A 307 or 308 asks for the same write again at another URL. Treat it as an error of the command's own unless the API documents that the first send was not applied.

## Page through an API's results

```ts
import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const API = "https://tracker.example.com/api";

const env = z.object({
  TRACKER_TOKEN: z.string().describe("API token from tracker.example.com/settings/tokens"),
});

const Issue = z.object({ id: z.number(), title: z.string(), state: z.enum(["open", "closed"]) });

const IssuePage = z.object({ items: z.array(Issue), nextPageToken: z.string().nullable() });

export const list = defineCommand({
  description: "List issues, newest first.",
  input: z.object({}),
  output: z.array(Issue),
  list: { limit: 50 },
  examples: [{ input: {} }],
  env,
  errors: {
    INVALID_CURSOR: { exit: "usage", description: "--cursor is not one this command returned." },
    API_REJECTED: { exit: "failure", description: "The API refused the request." },
  },
  async run({ limit, cursor }, ctx) {
    const url = new URL(`${API}/issues`);
    url.searchParams.set("per_page", String(limit));
    if (cursor !== undefined) url.searchParams.set("page_token", cursor);
    const response = await ctx.fetch(url, {
      headers: { authorization: `Bearer ${ctx.env.TRACKER_TOKEN}` },
    });
    if (response.status === 400 && cursor !== undefined) {
      throw ctx.fail("INVALID_CURSOR", "The API rejected --cursor.", {
        hint: "Pass the next.cursor of a previous `tracker issue list`, or drop --cursor to start over.",
      });
    }
    if (!response.ok) {
      throw ctx.fail("API_REJECTED", `The API answered ${response.status}.`, {
        details: { status: response.status },
      });
    }
    const page = IssuePage.parse(await response.json());
    return page.nextPageToken ? ctx.page(page.items, page.nextPageToken) : page.items;
  },
});
```

- **The cursor is the API's page token**, passed through unchanged. When the API pages with a URL, store the URL instead. The framework writes `next` with the same command and `--cursor` set to it. [Add a List Command](add-a-list-command.md) covers `limit`, `ctx.page` and `next`.
- **Ask the API for at most `limit` items.** A result longer than `limit` fails as `OUTPUT_INVALID`.
- **A page token the API rejects** is the caller's to fix, so it fails as a Usage Error.
- **The errors `ctx.fetch` raises** name the method, origin and path, never the query, so they never show a token passed in it. What the command puts in its own errors is its to keep clean: the snippets leave the API's body out of `details`, since a 4xx body may echo the query back.

## Upload a file

```ts
import { CliError, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const API = "https://tracker.example.com/api";

const env = z.object({
  TRACKER_TOKEN: z.string().describe("API token from tracker.example.com/settings/tokens"),
});

export const attach = defineCommand({
  description: "Attach a file to an issue.",
  input: z.object({
    id: z.number().int().describe("The issue's id"),
    path: z.string().describe("Path of the file to attach"),
  }),
  output: z.object({ attachmentId: z.string() }),
  positionals: ["id", "path"],
  examples: [{ input: { id: 42, path: "screenshot.png" } }],
  env,
  errors: {
    API_REJECTED: { exit: "failure", description: "The API refused the request." },
  },
  effect: "write",
  async plan({ id, path }, ctx) {
    return { id, file: await ctx.openFile(path) };
  },
  async apply({ id, file }, ctx) {
    const form = new FormData();
    form.append("file", file);
    const response = await ctx.fetch(`${API}/issues/${id}/attachments`, {
      method: "POST",
      headers: { authorization: `Bearer ${ctx.env.TRACKER_TOKEN}` },
      body: form,
    });
    if (!response.ok) {
      throw new CliError("API_REJECTED", `The API answered ${response.status}.`, {
        details: { status: response.status },
      });
    }
    const { id: attachmentId } = z.object({ id: z.string() }).parse(await response.json());
    return { attachmentId };
  },
});
```

- **`ctx.openFile(path)`** returns a `File` for a `fetch` body or a `FormData` part, named after the file and read from disk only as it is sent. A path that does not exist or is a directory fails as a Usage Error (`FILE_NOT_FOUND`, `NOT_A_FILE`, exit 2), and a file that cannot be read as `FILE_ACCESS_DENIED` (exit 5, permission), before anything is sent.
- **Open it in `plan`**, so `--dry-run` catches a bad path too. In the dry run the `File` prints as `{"name","size","type"}`, so the caller sees what would be sent.
- **Send from `apply`.** In `plan`, `ctx.fetch` sends only GET, HEAD, OPTIONS and TRACE; any other method fails as `UNSAFE_METHOD_IN_PLAN`, a bug in the CLI.
- This POST is the request that can end `UNANSWERED`: if the connection drops after the upload, the attachment may exist. The caller checks the issue before running `attach` again.
