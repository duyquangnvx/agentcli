# Check a CLI from outside

`cli.run` tests a command in-process, as in [Test a CLI](test-a-cli.md). Some of what a caller relies on shows only in a real process: the real exit code, a call that never ends, stdin left open, a pipe closed early, and the order of stderr and stdout under `2>&1`. `checkConformance` from `@duyquangnvx/agentcli-testkit` spawns your binary for each example and judges every call against [the runtime contract](../contract.md), which names the check behind each rule it shows.

```sh
npm install --save-dev @duyquangnvx/agentcli-testkit
```

Install the same version as the kernel: the two are released together, and the testkit takes the kernel and `zod` as peer dependencies.

## The test

`test/conformance.test.ts`:

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkConformance } from "@duyquangnvx/agentcli-testkit";

const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));

test("the CLI keeps the contract", { timeout: 120_000 }, async () => {
  const { ran, failures } = await checkConformance({
    command: [process.execPath, bin],
    skip: ["setup", "update"],
    env: { TRACKER_URL: "http://127.0.0.1:9" },
  });
  assert.deepEqual(failures, []);
  assert.ok(ran.includes("destructive-guard"));
});
```

- **`command`** is the argv that starts the binary. Its first word is found once, through `PATH` and against `cwd`, and every call runs that same file; a script path among the other words is used as it is, so it must be absolute. Each call appends its own words to it.
- **`skip`** lists command paths, as `--schema` names them, that get no call at all. Put `setup` and `update` from `@duyquangnvx/agentcli-setup` in it: even their dry run asks the npm registry for the latest version. A path that is not a command in `--schema` makes `checkConformance` reject, so a typo never skips nothing.
- **`env`** is added to the environment of every call but the destructive guard's, which keeps only its `PATH`: a variable your commands declare, a scratch data file, or, as here, a server URL where nothing listens, so an example that calls the server fails fast as `UNAVAILABLE` instead of reaching it. A call otherwise sees only `PATH` and a temporary `HOME` and `XDG_CONFIG_HOME`, so your own tokens and env file never reach it.
- **`cwd`** is where the calls run, by default a temporary folder that is removed afterwards. The destructive guard's call always runs in that temporary folder.

`checkConformance` returns `{ ran, failures }`. `ran` lists each check that judged at least one call, so a check with nothing to judge is visible by its absence. Each failure is `{ check, argv, expected, actual }`, with the words after `command` in `argv`, so you can repeat the call by hand. It rejects on a bad `skip`, a call it cannot spawn, or a platform other than POSIX: it needs process groups and signals, so it does not run on Windows.

## What it runs

It reads `--schema` first, then runs `--help`, two usage errors, and each command's examples. A command without examples gets one bare call, its path alone. Calls run side by side, at most one per core, and each is killed with its whole process group after a deadline.

- **A `read` command** runs as its example is written, once more with stdin an open pipe, and twice more with stdout or stderr closed.
- **A `write` or `destructive` command** runs only with `--dry-run`. A destructive example also runs once without it, in the temporary folder with only `PATH` from your `env`, to prove the guard refuses it; an example that carries `--confirm` fails and is never run.
- **A Job Command** gets `--wait 0` on every call, so it checks once and hands back `next`.
- **A List Command** runs its first example once more with `--limit 1`.
- **A slow call**, an example whose own call took 3 s or more, runs once more and gets SIGTERM 2 s after it starts, so the binary must handle SIGTERM within 2 s of starting. A call that ends before the signal gets no verdict. That call gets SIGKILL 5 s after the signal: the 2 s grace, one Resource's 2 s `dispose` grace and 1 s of slack.

The flags it adds go right after the command path, as in `tracker remove --dry-run 3`, so an example ending in a flag that takes a value cannot swallow them. Where it adds `--limit 1` or `--wait 0`, it drops the example's own `--limit` or `--wait` before any `--`, so each call carries one value, its own. A `write` or `destructive` example that carries `--dry-run` or `--no-dry-run` in any form before `--` fails `schema` and is never run, since it could turn the dry run off. It never runs a confirmed destructive call, a `next.command` or a `dryRun.command`.

## The checks

| Check | A call fails it when |
|---|---|
| `deadline` | it runs past 10 s |
| `output-limit` | it prints more than 4 MiB on stdout or stderr |
| `schema` | an example's argv runs another command than its own, or a `write` or `destructive` example carries `--dry-run` |
| `help` | `--help` does not exit 0 with text on stdout |
| `stdout-json` | a success prints anything but one JSON value on stdout |
| `error-line` | a failure prints on stdout, does not end stderr with an Error Line, or exits with another code than its Exit Class |
| `internal-error` | an example fails as `INTERNAL`, `OUTPUT_INVALID` or `UNSAFE_METHOD_IN_PLAN` |
| `undeclared-code` | a failure's code is declared neither on the command nor by the framework |
| `no-ansi` | piped output holds an ANSI escape |
| `usage-exit` | an unknown command or flag does not exit 2 |
| `stdin-closed` | it does not end while stdin is an open pipe nobody writes |
| `pipe-closed` | with stdout or stderr closed it prints a stack or exits with another code |
| `list-limit` | `--limit 1` prints anything but a JSON array of at most one item, ends stderr with a Next Line whose `next.command` is not a string or names no command, or fails without keeping the failure contract that `error-line`, `internal-error` and `undeclared-code` judge |
| `destructive-guard` | it runs without `--confirm`, or its dry run's `dryRun.command` lacks `--confirm <target>` |
| `job-wait` | a Job Command call other than its stdin one runs past 40 s, which fails `stdin-closed` instead, or its own call ends stderr with a Next Line whose `next.command` is not a string or names no read job |
| `framework-line-first` | under `2>&1` its `next` or `dryRun` line comes after the data |
| `sigterm-grace` | its own call exits 143; or, sent SIGTERM, it dies by the signal instead of exiting, runs on more than 2.5 s and then exits with another code than 143 or with a Framework Line on any line of stderr, exits 143 sooner with a Framework Line on any line, or is still running 5 s after the signal |

`framework-line-first` runs a call again with stdout and stderr on one pipe, for each call whose own run succeeded with a `next` or `dryRun` line: a dry run, a List Command's page with more to come, and a job still running. A binary whose `--schema` is not agentcli-shaped gets only `help` and `usage-exit`.

## Examples are the coverage

Every example is a call the testkit makes, so an example that combines flags or shows a value's format also widens what is checked. A command that fails for missing input in its bare call still passes, as any failure that keeps the contract does; give it an example to have its success checked too. Keep examples away from absolute paths to real data: a temporary `HOME` and folder cannot contain them.
