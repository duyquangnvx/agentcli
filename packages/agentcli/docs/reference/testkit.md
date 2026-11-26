---
title: testkit
description: Spawn a built CLI and check that it keeps the agentcli Contract with checkConformance.
type: reference
version: 0.3.x
prerequisites: [index]
related: [contract, test-a-cli]
---

# testkit

`checkConformance(options)` from `@duyquangnvx/agentcli/testkit` runs a CLI as real processes and judges each call against the [Contract](contract.md). It reads `--schema`, then calls `--help`, an unknown command and an unknown flag, and the examples of every command. It checks streams, exit codes, the Framework Line, signals and pipes. It is meant for a test in CI. This page assumes the [setup](../index.md#install).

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

It resolves to `{ ran, failures }`. `ran` lists each check that judged at least one call, so a check missing from it found nothing to judge, such as `destructive-guard` in a CLI with no destructive command. Each failure is `{ check, argv, expected, actual }`. It needs POSIX process groups and signals, so it throws on Windows. To run a `.ts` bin, use Node 23.6 or later, or put `tsx` in `command`, as in `["npx", "tsx", bin]`.

## Options

- **`command`**: the argv prefix that starts the CLI, used as given. A script path in it must be absolute.
- **`env`**: added to each call's minimal environment, which holds only `PATH`, a temporary `HOME` and `XDG_CONFIG_HOME`, and `AGENTCLI_READY_SOCKET` (see [Readiness](#readiness)). Give it what your examples need, such as a scratch store.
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
| `deadline` | A call does not exit within 10 s. |
| `output-limit` | A call writes more than 4 MiB to a stream. |
| `schema` | `--schema` is not a valid description, or an example does not run its own command. |
| `help` | `--help` does not exit 0 with text on stdout. |
| `stdout-json` | A successful call's stdout is not one JSON value. |
| `error-line` | A failed call does not end stderr with a valid Error Line, or its exit code does not match the code's Exit Class. |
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
| `sigterm-grace` | A call that runs for 3 s or more after it signals [readiness](#readiness) is run again, and the rerun gets the check's SIGTERM 2 s after it signals ready; the check never sends it before, and sends it to the command's own process only, as `docker stop` and `kill <pid>` do. A launcher in `command` that forwards it delivers it once; a wrapper, such as `sh -c`, must `exec` the CLI or forward signals for the CLI's shutdown to be what is checked, since otherwise the wrapper's own handling of SIGTERM is judged. The rerun fails when it is killed by the signal instead of exiting on its own, when it is still running 5 s after SIGTERM, or when its 10 s deadline, which restarts when it signals ready, passes first, as never ready if it had not signalled ready by then. A call that never signals ready is not picked, and a rerun that exits on its own before SIGTERM gets no verdict. |
