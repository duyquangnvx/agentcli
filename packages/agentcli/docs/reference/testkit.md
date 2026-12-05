---
title: testkit
description: Spawn a built CLI and check that it keeps the agentcli Contract with checkConformance, check a CLI installed from its tarball with checkInstall, and sign in through a Loopback Grant's login in a test with signIn.
type: reference
version: 0.3.x
prerequisites: [index]
related: [contract, test-a-cli, auth]
---

# testkit

`checkConformance(options)` from `@duyquangnvx/agentcli/testkit` runs a CLI as real processes and judges each call against the [Contract](contract.md). It reads `--schema`, then calls `--help`, `--version`, an unknown command and an unknown flag, and the examples of every command. It checks streams, exit codes, the Framework Line, signals and pipes. It is meant for a test in CI. [`checkInstall(installed)`](#checkinstall) checks a CLI installed from its tarball, as a release's smoke test. [`signIn(cli, options)`](#signin) signs in through a Loopback Grant's `login` in an in-process test. This page assumes the [setup](../index.md#install).

```ts
// test/conformance.test.ts
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkConformance } from "@duyquangnvx/agentcli/testkit";
import { expect, test } from "vitest";

const bin = fileURLToPath(new URL("../notes.ts", import.meta.url));
const fixture = fileURLToPath(new URL("./fixtures/notes.json", import.meta.url));

test("the CLI keeps the agentcli Contract", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "notes-conformance-"));
  try {
    const store = join(dir, "notes.json");
    await copyFile(fixture, store);
    const { failures } = await checkConformance({
      command: [process.execPath, bin],
      env: { NOTES_FILE: store },
      skip: ["setup", "update"],
    });
    expect(failures).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
```

It resolves to `{ ran, failures }`. `ran` lists each check that judged at least one call, so a check missing from it found nothing to judge, such as `destructive-guard` in a CLI with no destructive command. Each failure is `{ check, argv, expected, actual }`. A call killed at its time limit or past the output limit fails only the check that limit belongs to, `output-limit` or the time limit's own (`deadline`, `job-wait`, `stdin-closed` or `sigterm-grace`), described the same way whichever check made the call. It needs POSIX process groups and signals, so it throws on Windows. To run a `.ts` bin, use Node 23.6 or later, or put `tsx` in `command`, as in `["npx", "tsx", bin]`.

## checkConformance options

- **`command`**: the argv prefix that starts the CLI, used as given. A script path in it must be absolute.
- **`env`**: added to each call's minimal environment, which holds only `PATH`, a temporary `HOME` and `XDG_CONFIG_HOME`, `NO_UPDATE_NOTIFIER=1` so no call starts an [Update Check](setup.md#the-update-check) that outlives the run, `AGENTCLI_OUTPUT_DIR` set to a folder inside the temporary one, so [Output Files](define-command.md#output-files) land there and never in `cwd`, and `AGENTCLI_READY_SOCKET` (see [Readiness](#readiness)). Give it what your examples need, such as a scratch store.
- **`cwd`**: where calls run. The default is the temporary folder.
- **`skip`**: command paths, as `--schema` names them (`"deploy status"`), that get no call. Skip commands that reach the network or the machine, such as `setup` and `update`.

## Readiness

For each call the testkit listens on a Unix domain socket at a short temporary path and sets `AGENTCLI_READY_SOCKET` to that path. A call signals ready by connecting and sending a newline; only a first byte `\n` on a connection counts. The variable survives launchers such as `npx tsx`, as systemd's `NOTIFY_SOCKET` does.

`main` does this right after installing its SIGINT and SIGTERM handlers: it removes `AGENTCLI_READY_SOCKET` from `process.env`, so child processes do not inherit it, checks that the value is an absolute path, connects, sends `\n`, and closes its side once the byte is written, without waiting for the listener, all before reading the env file; a SIGINT or SIGTERM meanwhile cancels the call as usual. A value that is not an absolute path, or a socket it cannot reach, fails the call `ENV_INVALID` (exit 2) with its Error Line on stderr and nothing on stdout. A CLI not built on `main` must do the same once its SIGTERM handler is installed to be checked by `sigterm-grace`. The first readiness on the socket counts, so a wrapper that runs another agentcli CLI before the one under test unsets `AGENTCLI_READY_SOCKET` for it.

## What it calls

- Each example of each command, or a bare call when a command has no examples. Read commands run for real, so their examples must succeed against the `env` you pass. Write and destructive examples run with `--dry-run`, and Job Commands with `--wait 0`.
- The first example of each List Command again, with `--limit 1`.
- Each destructive example again, without `--dry-run`, to see it refused.
- An example that already has `--dry-run`, or `--confirm` on a destructive command, is reported, because the testkit adds those flags itself.

## Checks

| Check | Fails when |
|---|---|
| `deadline` | A call does not exit within 10 s, or a process it leaves holds its stdout or stderr open past then. |
| `output-limit` | A call writes more than 4 MiB to a stream. |
| `schema` | `--schema` is not a valid description, or an example does not run its own command. |
| `help` | `--help` does not exit 0 with text on stdout. |
| `version` | `--version` does not exit 0 with `{ version, docs, changelog, latest, upToDate }` on stdout, `latest` and `upToDate` both `null` or both set. |
| `stdout-json` | A successful call's stdout is not one JSON value. |
| `stdout-binary` | A successful call's stdout holds a NUL byte or bytes that are not UTF-8. |
| `content-in-data` | A string in a successful call's data is 30,000 characters or longer, the smallest limit an agent harness reads, or is a base64 `data:` URL at any length. Each string counts on its own, whatever the data's total size, and other text is never guessed to be base64. Write such content with [`ctx.saveFile`](define-command.md#output-files). |
| `output-file` | An Output File that the command's `output` places in a successful call's data, as `{"$ref":"#/$defs/OutputFile"}` under a property, an array's items, or a nullable union, names no file, one the testkit cannot read, or one whose size is not its `size`. A `{ path, size, type }` that `output` does not place there, or one inside a union of several non-null variants, is not checked. |
| `error-line` | A failed call does not end stderr with a valid Error Line, its exit code does not match the code's Exit Class, or it carries `applied` from a command whose `--schema` publishes no `applied`. |
| `internal-error` | A call fails as `INTERNAL`. |
| `undeclared-code` | A call fails with a code that neither the framework nor the command publishes. |
| `no-ansi` | Piped output holds ANSI escapes. |
| `usage-exit` | An unknown command or flag does not exit 2. |
| `stdin-closed` | A call does not exit within its deadline when stdin is an open pipe that nobody writes to. |
| `pipe-closed` | A call misbehaves or hangs when its stdout or its stderr is closed early. |
| `list-limit` | `--limit 1` returns more than one item, or a `next` whose command runs no command in `--schema`. |
| `destructive-guard` | A dry run lacks its `dryRun` line, or a destructive call without `--confirm` is not refused with `CONFIRMATION_REQUIRED`. |
| `job-wait` | A Job Command at `--wait 0` takes longer than 40 s, or hands back a `next` whose command is not a read job in `--schema`. |
| `framework-line-first` | Under `2>&1`, the Framework Line does not come before the data. |
| `sigterm-grace` | A call that runs for 3 s or more after it signals [readiness](#readiness) is run again, and the rerun gets the check's SIGTERM 2 s after it signals ready; the check never sends it before, and sends it to the command's own process only, as `docker stop` and `kill <pid>` do. A launcher in `command` that forwards it delivers it once; a wrapper, such as `sh -c`, must `exec` the CLI or forward signals for the CLI's shutdown to be what is checked, since otherwise the wrapper's own handling of SIGTERM is judged. The rerun fails when it is killed by the signal instead of exiting on its own, when it is still running 5 s after SIGTERM, or when it has not signalled ready within its 10 s deadline. A call that never signals ready is not picked, and a rerun that exits on its own before SIGTERM gets no verdict. |

## checkInstall

`checkInstall(installed)` from `@duyquangnvx/agentcli/testkit` checks that a CLI installed from its tarball starts. `installed` is the installed package's folder, such as `node_modules/@acme/notes` after `npm install ./acme-notes-1.2.3.tgz`.

```ts
import { join } from "node:path";
import { checkInstall } from "@duyquangnvx/agentcli/testkit";

checkInstall(join(scratch, "node_modules", "@acme", "notes"));
```

- It reads the installed `package.json` and picks the bin named after the package without its scope, `notes` for `@acme/notes`, else the only bin. A `bin` given as one path is the package's own.
- It runs `node <bin file> --version` with the running Node, `process.execPath`, not the shim npm puts on `PATH`, since Node cannot spawn a Windows `.cmd` without a shell. The call gets this process's environment with `NO_UPDATE_NOTIFIER=1`, so it starts no [Update Check](setup.md#the-update-check), and closed stdin.
- It passes when the call exits 0 within 30 s and prints JSON whose `version` equals the installed `package.json`'s.
- It is synchronous, returns nothing, and throws an `Error` naming what is wrong: a `package.json` it cannot read or that lacks a `name` or a `version`, no bin, several bins with none named after the package, a bin file missing from the package, a call that fails, is killed or times out (with its stderr), stdout that is not such JSON, or another version.
- It spawns no process group and sends no signal, so it runs on Windows too.

## signIn

`signIn(cli, options)` from `@duyquangnvx/agentcli/testkit` signs in through a [Loopback Grant](auth.md#loopbackgrantoptions)'s `login` in a test. Under `cli.run` such a `login` fails `LOGIN_LISTENER_FAILED` at once, since only `main()` has an entry to run again as the listener; `signIn` runs the listener in-process instead and lets the test play the provider and the browser.

```ts
import { signIn } from "@duyquangnvx/agentcli/testkit";

const env = { XDG_CONFIG_HOME: scratch, AGENTCLI_TOKEN_STORE: "file" };
const result = await signIn(cli, {
  env,
  fetch: provider.fetch,
  redirect: (authorizationUrl) => {
    expect(authorizationUrl.searchParams.get("access_type")).toBe("offline");
    return new URLSearchParams({ code: "code-1", state: authorizationUrl.searchParams.get("state") ?? "" });
  },
});
expect(result.data).toEqual({
  state: "signed-in",
  server: "https://oauth2.googleapis.com",
  account: { key: "UCalice", label: "Alice" },
});

const videos = await cli.run(["videos", "list", "--account", "UCalice"], { env, fetch: provider.fetch });

const forged = await signIn(cli, {
  env,
  fetch: provider.fetch,
  redirect: () => new URLSearchParams({ code: "code-2", state: "not-the-listener's" }),
});
expect(forged.error?.code).toBe("LOGIN_LISTENER_FAILED");
```

It runs `login` through `cli.run`, reads `authorizationUrl` from the pending result, calls `redirect` with it, sends the query `redirect` answers to the listener's `redirect_uri` as the browser would, and runs `login` again as `next`. After it, the scratch store holds a real Token Set, so a command test signs in once and then calls commands with `--account`, refreshing and handling a 401 for real.

- It never throws for a failed `login`: it resolves to the `RunResult` of the last call it made, the first one if `login` failed before it was pending, else `next`'s, which is `signed-in` with the Account `identify` named on success. A `login` already signed in resolves to its first result.
- It stops every listener before it resolves, failure or not, so no listener or port is left open. It stops the listener before it calls `next`, so the listener's heartbeat cannot keep the flow alive while `next` waits.
- A redirect with the wrong `state` ends `LOGIN_LISTENER_FAILED`. The listener answers such a request 400 and goes on waiting for the right one (RFC 8252 §8.9), so nothing is recorded, and only the stopped listener's heartbeat going stale, 15 s old on `clock`, ends the flow. On `signIn`'s own clock, or a fake one whose sleep moves its time, that happens at once.
- `redirect` may be async. An error it throws, such as a failed assertion, rejects `signIn`.
- It rejects, rather than resolving to a call's result, when it cannot play the sign-in: the authorization URL has no `redirect_uri`, the listener answers the redirect 404, as for a query `redirect` left empty, or a listener's `cli.run` rejects. Any other page the listener answers, such as the 400 for a wrong `state`, is left for `next` to report.
- The listener runs in-process on the test's `fetch`, and sends to the provider's token endpoint and `identify` as the spawned one would. It reads `now` from the calls' clock, while its own waits are short real ones, since a fake sleep that returns at once would starve the redirect's request. Nothing is spawned, so it runs on every platform `cli.run` does, Windows included.
- A `login` that is not a Loopback Grant's, one whose first call succeeds but returns neither a pending `authorizationUrl` nor `signed-in` and starts no listener, rejects after `login`'s first call with an error saying so. A first call that fails resolves to its `RunResult`, as any failed `login` does.

A Device Grant's `login` needs no `signIn`: it already runs under `cli.run`, the test's fake provider approving the code and the test calling `login` again as `next`.

### signIn options

- **`env`**: each call's environment, as `cli.run` takes it, such as `XDG_CONFIG_HOME` set to the absolute path of a scratch folder and `AGENTCLI_TOKEN_STORE=file`. The listener gets it too.
- **`fetch`**: the test's fake provider, which `login`, its listener and `identify` send with.
- **`clock`**: optional; what the two `login` calls read the time from and sleep with, as `cli.run`'s `clock`. The listener reads only `now` from it. The default is a fake clock of `signIn`'s own that starts at the current time and whose every sleep moves its time on and returns at once, so every case, a wrong `state` included, finishes at once.
- **`login`**: optional; the `login` command's words. The default is `["auth", "login"]`.
- **`redirect(authorizationUrl)`**: plays the provider at its authorization page. It gets the authorization URL as a `URL`, can check its parameters, and answers the redirect's query as `URLSearchParams`: `{ code, state }`, a wrong `state`, or the provider's `{ error, state }`. It may return a promise.

