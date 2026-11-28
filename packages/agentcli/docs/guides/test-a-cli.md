---
title: Test a CLI
description: Test commands in-process with cli.run, faking the API, Resources and the clock, then check the built CLI against the Contract.
type: how-to
version: 0.3.x
prerequisites: [index]
related: [reference/create-cli, reference/define-resource, reference/testkit]
---

# Test a CLI

Test a CLI through `cli.run(argv, options)`. It runs one call in-process, exactly as a caller would make it, and returns `{ exitCode, stdout, stderr, data, error, next, dryRun }`. Assert on those. Then add one [`checkConformance`](../reference/testkit.md) test that spawns the real bin. This guide uses vitest and the commands from [A first CLI](../index.md#a-first-cli) and [defineCommand](../reference/define-command.md): `add`, `list`, `remove`, and `deploy: { start, status }`, all registered in `cli.ts`.

```ts
// test/notes.test.ts
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import { cli } from "../cli.ts";

let env: { NOTES_FILE: string };

beforeEach(async () => {
  const file = join(await mkdtemp(join(tmpdir(), "notes-")), "notes.json");
  await writeFile(file, JSON.stringify([{ id: 1, text: "a" }, { id: 2, text: "b" }, { id: 3, text: "c" }]));
  env = { NOTES_FILE: file };
});

const stored = async () => JSON.parse(await readFile(env.NOTES_FILE, "utf8"));

test("add returns the note with the next id", async () => {
  const { exitCode, data } = await cli.run(["add", "buy milk"], { env });
  expect(exitCode).toBe(0);
  expect(data).toEqual({ id: 4, text: "buy milk" });
});

test("remove refuses without --confirm and changes nothing", async () => {
  const { exitCode, error } = await cli.run(["remove", "3"], { env });
  expect(exitCode).toBe(2);
  expect(error?.code).toBe("CONFIRMATION_REQUIRED");
  expect(await stored()).toHaveLength(3);
});

test("a dry run of remove hands back the confirmed call", async () => {
  const { exitCode, dryRun } = await cli.run(["remove", "3", "--dry-run"], { env });
  expect(exitCode).toBe(0);
  expect(dryRun?.command).toBe("notes remove 3 --confirm 3");
  expect(await stored()).toHaveLength(3);
});

test("a missing NOTES_FILE fails before any work", async () => {
  const { exitCode, error } = await cli.run(["list"]);
  expect(exitCode).toBe(2);
  expect(error?.code).toBe("MISSING_ENV");
});
```

`env` defaults to empty, so no variable leaks in from the machine running the tests. The env file is not read unless you pass `envFile`.

## Fake the API

Pass `fetch` to answer `ctx.fetch` without a network. Record what the command sent, and check that too.

```ts
test("deploy start waits until the deploy is live", async () => {
  const sent: string[] = [];
  const states = ["running", "running", "live"];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    sent.push(`${init?.method ?? "GET"} ${String(input)}`);
    if (init?.method === "POST") return Response.json({ id: "d-42" });
    return Response.json({ id: "d-42", state: states.shift() });
  };
  let now = 0;
  const clock = { now: () => now, sleep: async (ms: number) => void (now += ms) };

  const { exitCode, data } = await cli.run(
    ["deploy", "start", "--env", "staging", "--release", "1.4.0"],
    { fetch, clock },
  );

  expect(exitCode).toBe(0);
  expect(data).toEqual({ id: "d-42", state: "live" });
  expect(sent[0]).toBe("POST https://deploy.example.com/v1/deploys");
});
```

Without the fake `clock`, the status checks would sleep for real, 1 s and then 2 s. With it, the wait passes instantly. To test a failure, return `new Response(null, { status: 503 })` and expect `UNAVAILABLE` with exit 4. The [ctx.fetch table](../reference/define-command.md#ctxfetch) lists what each status becomes.

## Fake a Resource

`resources: [replace(resource, fake)]` swaps a Resource for a value checked against its `create`'s return type. The real `create` and `dispose` never run, so neither does anything they connect to. The [defineResource page](../reference/define-resource.md#replace-in-tests) has the snippet.

## Sign in

A command that uses [`auth`](../reference/auth.md) needs a signed-in Account. With a Device Grant, run `login` through `cli.run` against a fake provider that approves the code, then run it again as `next`. With a Loopback Grant, `login` cannot start its listener under `cli.run`; [`signIn`](../reference/testkit.md#signin) runs it in-process and lets the test answer the provider's redirect. Either way the scratch store then holds a Token Set, and the commands run with `--account` against it.

## Test the text a person sees

Pass `isTTY: true` to get `render`'s text and the human error format instead of JSON. `data` and `error` are then unset, so assert on `stdout` and `stderr`.

## Check the built CLI

`cli.run` tests your commands. It does not test the process: signals, closed pipes, stdin, output limits. [`checkConformance`](../reference/testkit.md) spawns the bin and covers those, using the commands' `examples`. Run it in CI, with a scratch store in `env`.
