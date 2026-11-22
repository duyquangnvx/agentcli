# Testkit package

Status: resolved

This spec ports the conformance testkit onto the rewritten kernel as a sibling package, `@duyquangnvx/agentcli-testkit`. The design was grilled on 2026-11-19. Domain terms are defined in [GLOSSARY.md](../../GLOSSARY.md); design vocabulary comes from the `codebase-design` skill.

Fixed inputs, not reopened:

- the [testkit spec](../testkit/spec.md);
- the Testkit parts of [target](../target/spec.md), [long-jobs](../long-jobs/spec.md) and [output-under-pipes](../output-under-pipes/spec.md);
- ADRs 0002 (amended by this spec), 0006, 0010, 0012 and 0015.

This spec records only where the port departs from those inputs, and the slices. [docs-lint](../docs-lint/spec.md) is dropped (`wontfix`), so the testkit holds only `checkConformance`.

## Problem Statement

`cli.run` tests a command in-process. It cannot see what only a real process shows:

- a pipe closed early;
- stdin left open;
- the real exit code;
- the order of stderr and stdout under `2>&1`;
- a call that never ends.

The kernel rewrite deleted v0.1.3's testkit. Four kernel tickets left checks waiting for it: `destructive-guard` with `--confirm`, `framework-line-first`, `job-wait`, and "the testkit's checks pass on the example CLI". An Author therefore cannot prove their CLI keeps the Contract from outside. agentcli itself also has no check that its example keeps it.

The kernel also requires every command to have at least one example. That forces meaningless examples on commands with no input, such as `setup` and `update`. Those examples then make a conformance run call the network.

## Solution

`@duyquangnvx/agentcli-testkit` exports `checkConformance`. An Author calls it from any test runner with the argv that starts their binary. It spawns the binary as a real process for each example and judges the calls against the Contract. It returns which checks ran and every failure, with the argv that produced it.

agentcli runs it on the example CLI in `pnpm check`. The kernel makes `examples` optional, and a command without examples is judged through one bare call.

## User Stories

Author: a coding agent writing a CLI on agentcli. Caller: a coding agent running that CLI. Maintainer: whoever builds agentcli.

### Running a conformance check

1. As an Author, I want `checkConformance({ command })` with the argv prefix that starts my binary, so that any test runner can assert `failures` is empty.
2. As an Author, I want the result to list the checks that judged at least one call, so that a check with nothing to run is visible by its absence.
3. As an Author, I want each failure to name its check, the argv, what was expected and what happened, so that I can reproduce it by hand.
4. As an Author, I want each call to see only `PATH`, a temporary `HOME` and `XDG_CONFIG_HOME`, and the `env` I pass, so that my own tokens and env file never reach a run.
5. As an Author, I want calls to run in a temporary folder unless I pass `cwd`, so that a run never touches my working tree.
6. As an Author, I want write commands run only with `--dry-run`, so that a conformance run never changes anything.
7. As an Author, I want to pass `skip` with command paths the testkit must not run, so that commands that reach the network even in a dry run, such as `setup` and `update`, stay out of my tests.
8. As an Author, I want a `skip` path that is not a command in `--schema` to be reported, so that a typo does not silently skip nothing.
9. As an Author, I want every call killed after a deadline, its whole process group included, so that a hung command fails the check instead of hanging my test suite.
10. As an Author, I want a clear error on Windows, so that I am not misled by checks that rely on POSIX process groups and signals.

### What is checked

11. As a Caller, I want `--help` to exit 0 and print something, so that I can always discover the CLI.
12. As a Caller, I want a successful example to print exactly one JSON value on stdout, so that I can parse it.
13. As a Caller, I want a failure to print nothing on stdout, to end stderr with an Error Line, and to exit with its code's Exit Class, so that I can react to it.
14. As a Caller, I want no example to end in a framework failure code (`INTERNAL`, `OUTPUT_INVALID`, `UNSAFE_METHOD_IN_PLAN`), so that a crash is caught before I meet it.
15. As a Caller, I want every failure code declared on the command or by the framework, so that `--schema` tells me every code I can get.
16. As a Caller, I want no ANSI escapes when output is piped, so that what I read is clean.
17. As a Caller, I want an unknown command and an unknown flag to exit 2, so that I can tell my mistake from the CLI's.
18. As a Caller, I want a command to end even when stdin is an open pipe nobody writes, so that a call never hangs waiting for input.
19. As a Caller, I want a read command to end quietly with its own exit code when I close its stdout or stderr early, so that `| head` never prints a stack.
20. As a Caller, I want a List Command to honour `--limit 1`, and its `next.command` to name a real command, so that paging works.
21. As a Caller, I want a `destructive` command to refuse to run without `--confirm`, with `CONFIRMATION_REQUIRED` and exit 2, and its dry run to hand back a call that carries `--confirm`, so that I never destroy by accident.
22. As a Caller, I want a Job Command run with `--wait 0` to end within the job deadline, and its `next` to name a read job, so that I can always get back to a started job.
23. As a Caller, I want the Framework Line before the data under `2>&1`, so that `head -c` keeps it.
24. As an Author, I want a binary whose `--schema` is not agentcli-shaped to get only the generic checks, so that the testkit is usable on any CLI.

### Examples

25. As an Author, I want `examples` to be optional on every command, so that a command whose help already says everything needs none.
26. As an Author, I want help and `--schema` to leave out the Examples section when a command has none, so that output never shows an empty heading.
27. As an Author, I want each example I do give still checked against the input schema and its rendered Command Line, so that the examples I write stay correct.
28. As an Author, I want a command without examples judged through one bare call (`--dry-run` for a write), so that the testkit still covers it.
29. As an Author, I want the add-a-command how-to to say when an example earns its place, so that I write examples where they help.

### Building agentcli

30. As a Maintainer, I want the testkit as a sibling package with the kernel and zod as peerDependencies, so that it runs against the one kernel the CLI uses.
31. As a Maintainer, I want `pnpm check` to run `checkConformance` on the example CLI from source, so that every change to the kernel is checked from outside.
32. As a Maintainer, I want `test:pack` to install the kernel and testkit tarballs side by side and run `checkConformance`, so that the published pair is shown to work.
33. As a Maintainer, I want the kernel tickets' deferred testkit items closed, so that nothing waits on a package that exists.

## Implementation Decisions

### Package

- `@duyquangnvx/agentcli-testkit` sits in its own workspace package. The kernel and `zod` are peerDependencies, as for setup. An Author installs it as a devDependency.
- It imports only `zod`, `node:` builtins and, for types, the kernel's public entry. zod validates `--schema`, which is external input. `checkConformance` is black-box: it learns everything about a CLI from the binary's `--help` and `--schema`.
- The old spec's Biome boundary rules are dropped, because the package boundary enforces them (ADR 0015).
- `Failure` keeps one shape, `{ check, argv, expected, actual }`. It was only going to become a tagged union for docs-lint.

### Interface

- `checkConformance({ command, env?, cwd?, skip? }) → Promise<{ ran, failures }>`, otherwise as in the testkit spec.
- `skip` lists command paths as `--schema` names them. A skipped command runs no call in any check. A path that `--schema` does not list makes `checkConformance` reject before any call, naming the path.
- On a platform other than POSIX, `checkConformance` rejects before any call, with a message saying the testkit needs POSIX process groups and signals.

### Kernel change: optional `examples`

- `examples` becomes optional in the definition types. `createCli` keeps checking each example given: its input schema, and that its rendered Command Line survives a parse. A command without examples is no longer an issue.
- Help leaves out the Examples section, and `--schema` leaves out `examples`, for a command without any.
- ADR 0002 is amended to match (done during grilling), and the kernel spec's Author API section records the change.
- The add-a-command how-to says an example belongs where a call combines flags or a value has a format its type does not show.
- `setup` and `update` in the setup package drop their `{ input: {} }` examples.

### Calls for a command without examples

The testkit makes one bare call for a command that has no examples: its path alone, with `--dry-run` for a `write` or `destructive` command. Every check that judges an example judges this call the same way. A failure caused by required input missing from that call follows the contract, so it passes, as any failing example does.

### Checks

The testkit spec has twelve checks. This port adds the deferred ones, worded as their own specs decide:

- **`destructive-guard`** (target spec, Testkit):
  - It reads `target` from `--schema`, asserts a destructive example carries no `--confirm`, and runs it without `--dry-run`, expecting exit 2 with `CONFIRMATION_REQUIRED`.
  - It parses the dry run's `dryRun.command` to the same command path and asserts it carries `--confirm`.
  - It never runs that confirmed call.
- **`job-wait`** (long-jobs spec):
  - It appends `--wait 0` to every Job Command it runs. It runs read jobs that way, and write jobs only with `--dry-run`.
  - Each call must end within `JOB_WAIT_DEADLINE_MS` (40 s).
  - A `next`, when present, must name a read job in `--schema`.
- **`framework-line-first`** (output-under-pipes spec): under `2>&1`, the Framework Line comes before the data. This check runs the calls that produce a Framework Line with data: the dry run of a write, a List Command's page with `next`, and a job still running (slice 05, Author API).

### Author API

Where the build departs from or settles what the inputs left open, slice by slice:

- **`checkConformance` reads `--schema` first, alone, and rejects a bad `skip` before any other call** (slice 01). `--schema` is the one call a `skip` check needs, so "before any call" means before any judged call. A binary whose `--schema` is not agentcli-shaped lists no commands, so every `skip` path rejects there. `--help` and the examples then run concurrently.
- **A call is settled only once its process group is gone and its pipes are closed** (slice 01, review). The group is polled every `GROUP_POLL_MS` (25 ms), and a group holding only zombies counts as gone, since its members cannot run and their parent may never reap them (`/bin/ps -A -o pgid=,stat=`, by absolute path so the caller's `PATH` cannot hide it, each run bounded by the time left in its wait). After the child closes, the group gets SIGKILL before any probe, so whatever is left in it dies. A probe that fails kills the group, closes the testkit's ends of the pipes, and rejects with its error. At the deadline the group gets SIGTERM and the call settles as soon as the group is gone, or after `KILL_GRACE_MS` with SIGKILL; a SIGKILL is followed by a bounded wait, `SETTLE_AFTER_KILL_MS` (2 s), and then the testkit closes its own ends of the pipes. So `checkConformance` never returns while a process it started still runs in that group, and never hangs. A known limit: a grandchild that leaves the group (`setsid`) and keeps the pipe open is not killed; the call settles as killed once the wait ends. A known limit: a helper that leaves the group (`setsid`, or spawned `detached`) is never cleaned up, so one that closes its pipes keeps running after `checkConformance` returns; a SIGTERM to the group misses it too.
- **Two checks beyond the testkit spec's twelve: `schema` and `output-limit`** (slice 01, review). `schema` judges what `--schema` describes: an example whose `argv` does not run its own command fails it, naming the argv, the example's line and the command it runs, and that example is never run, so a `read` example cannot smuggle a write or a skipped command into a call. The command an argv runs is the longest command path in `--schema`, skipped ones included, that its first words spell: an example of `item` with argv `item delete` runs `item delete`. `output-limit` judges every call: one that prints more than `OUTPUT_LIMIT_BYTES` (4 MiB) on stdout or stderr is killed at once and fails it, on any binary, and `output-limit` then joins `ran`. Both join `deadline` in `ran` whenever `--schema` is agentcli-shaped.
- **A `--schema` that does not end fails `deadline`** (slice 01, review), and the run goes on with the generic checks; `skip` is not checked against a `--schema` that never answered.
- **At most `availableParallelism()` calls run at once, and every call ends before `checkConformance` settles** (slice 01, review). A call that cannot be spawned, such as one whose argv holds NUL, makes `checkConformance` reject with `Cannot run <argv>: <reason>`, but only after every other call has ended and the temporary folder is removed.
- **`error-line` reads the Error Line strictly** (slice 01, review): stderr may end in one `\n` or `\r\n` and holds no other `\r` on that line, and the line before must be exactly `{ "error": { code, message, hint?, details?, retryable } }`, typed as the kernel's `ErrorBody`, with no other key. `no-ansi` also catches the C1 CSI, `\u009b`.
- **The flags the testkit adds go right after the command path** (slice 04, review): `wipe --dry-run x`, `items --limit 1 --tag a`, so an example ending in a flag that takes a value, such as `wipe x --note`, cannot take `--dry-run` as that value and run for real. The kernel parses flags anywhere before `--`. A known break: a switch takes a following `true` or `false`, so an example whose first word after the path is a boolean positional's `true` or `false` fails as `UNEXPECTED_ARGUMENT`, which follows the contract and passes, but leaves that example's dry run unexercised.
- **A destructive example runs with `--dry-run`, and once more as authored for `destructive-guard`** (slice 04), in the temporary folder with only `HOME`, `XDG_CONFIG_HOME` and the `PATH` every other call uses, the caller's if its `env` sets one, so the binary resolves the same; the caller's other variables and `cwd` are dropped. A known limit: an example holding an absolute path to real data still reaches it in that call if the CLI's guard is broken, since a temporary `HOME` and `cwd` cannot contain an absolute path.
- **An example of a destructive command that carries a confirmation fails `destructive-guard` and is never run** (slice 04, review), in any mode: none of its calls is made. It carries one when a word before any `--` word is `--confirm` or starts with `--confirm=`. This is word-based and conservative: a value that happens to be `--confirm`, as in `--name --confirm`, counts too.
- **`list-limit` runs a read List Command's first runnable example, or its bare call, plus `--limit 1`** (slice 04), with the caller's `env` and `cwd`. "Runnable" means one the `schema` check lets run. A failure of that call is judged as an example's is, by `error-line`, `internal-error` and `undeclared-code`, but reported as `list-limit`; a success must print a JSON array of at most one item. Only a `read` command gets `--limit`.
- **A Next Line or dry-run line is read from the last line of stderr, as strictly as the Error Line** (slice 04): a last line that is a JSON object with a `next` key, but no string `next.command`, fails `list-limit`, and the same with `dryRun` fails `destructive-guard`. A missing line is not judged: `next` is optional, and a dry run without its line is left to `framework-line-first`.
- **A `next.command` or `dryRun.command` is split into words as the kernel quotes it** (slice 04): bare words, single-quoted runs and `\'`, by `shellWords`; a line left with an open quote or escape names no command. Its first word, the CLI name, is dropped, and the rest must run a command by the same longest-prefix rule as `schema`: any command for `next`, the example's own for `dryRun`. The `dryRun.command` must also carry a confirmation with a value before any `--` word: `--confirm=<non-empty>`, or a `--confirm` word followed by another word. A quoted value holding `--confirm` does not count, nor does a trailing bare `--confirm` or one after `--`. A known limit: a value that is itself `--confirm`, as in `--note '--confirm'`, passes, since telling it from the flag needs the CLI's parser. The testkit compares no values: it reads `target` from `--schema` only to name `--confirm <target>` in the failure, since matching values would need the CLI's grammar. That call is never run.
- **`usage-exit` calls the binary with no command: `agentcli-testkit-unknown-command`, and `--agentcli-testkit-unknown-flag`** (slice 02). When `--schema` has a command whose first word, or a global flag, with that name, the testkit adds `-2`, `-3` and so on until the name is free. On an agentcli-shaped binary a usage call that is killed fails `deadline`; on any other it fails `usage-exit`, as `help` does.
- **The stdin call is judged by `stdin-closed` alone, but one past the output limit fails `output-limit`** (slice 02), since `output-limit` judges every call. A failure two calls find, such as the same `output-limit` from an example and its stdin call, is listed once.
- **`pipe-closed` runs only once the example's own call has exited**, since it compares exit codes (slice 02). Its two calls, stdout closed then stderr closed, run one after the other in that example's slot, so they count toward the parallel cap. A stack is a line matching `STACK_FRAME`, `/^\s+at \S/m`, Node's frame format; with stderr closed the testkit sees no stderr, so only the exit code is judged. A closed-pipe call that is killed or overflows fails `deadline` or `output-limit`. So that the binary cannot write before the pipe is closed, the call starts as `/bin/sh -c 'read gate; exec "$@" </dev/null'` holding the binary's argv, with stdin a pipe; the testkit closes its end of stdout or stderr, then of that stdin, and only then does the shell exec the binary through `/usr/bin/env -u PWD -u OLDPWD -u SHLVL`, which drops the variables the shell adds unless the caller's `env` sets them. The binary keeps the call's pid and group, and its stdin is `/dev/null`, as in every other call but the stdin one.
- **`internal-error` and `undeclared-code` judge only an example's own call, and only when it fails** (slice 03), beside `error-line`, as the testkit spec's "every check that reads output judges that one call" says: the stdin call is judged by `stdin-closed` alone and the closed-pipe calls by `pipe-closed` alone. Both read the code from the Error Line `error-line` accepts, so a call without a valid Error Line fails only `error-line`, and both join `ran` once an example fails, as `error-line` does. The failure-class codes are the constant `FAILURE_CLASS_CODES`, not read from `--schema`, since `--schema` publishes each code's `exitCode` and `description` only, and exit 1 holds `UNANSWERED` and `CONNECTION_NOT_SECURE`, which are not bugs. A code counts as declared only as an own key of the command's errors or the root `errors`, so `constructor` is undeclared. A used Resource's codes need nothing of the testkit: the kernel lists them on the command in `--schema`.
- **`Failure` and `Conformance` are read-only**: `argv`, `ran` and `failures` are `readonly` arrays, since a caller only reads them.
- **The testkit imports no kernel type** (slice 01). It learns the CLI from `--schema`, validated by its own zod schema, so the kernel peer dependency only pins the pair an Author installs.
- **The example CLI's conformance test is `examples/todo/test/conformance.test.ts`** (slice 01), where an Author's would be, with the testkit as the example's devDependency. Its `TODO_FILE` is a copy of `examples/todo/test/fixtures/todos.json`: two open items and no id 3, so `todo show 3` fails as `NOT_FOUND` and `error-line` judges a real failure.
- **The Compiled command's `examples` is optional** (slice 01), and `CommandDescription.examples` too, so help and `--schema` tell "none" from an empty list without a default spread through `compile`.
- **The testkit package is versioned with the kernel and released with it** (slice 05): `scripts/release.ts` lists it beside the kernel and setup.
- **A Job Command is one `--schema` marks with `job`, and every call of it gets `--wait 0` and `JOB_WAIT_DEADLINE_MS`** (slice 05): its example, stdin, closed-pipe and `2>&1` calls, and `destructive-guard`'s call without `--dry-run`. `--wait 0` goes right after the command path, after `--dry-run` for a write: `start --dry-run --wait 0 web`. Such a call past 40 s fails `job-wait` in place of `deadline`; its stdin call still fails `stdin-closed`, naming 40000 ms. `next` is judged on the example's own call only, read as strictly as `list-limit` reads it: a malformed Next Line, or a `next.command` whose words after the CLI name do not run a read job, a `read` command whose `job.resume` is its own path, fails `job-wait`.
- **`framework-line-first` re-runs a call that succeeded with a `next` or `dryRun` line as its last stderr line, with stdout and stderr on one pipe** (slice 05): an example's own call, a dry run included, and `list-limit`'s call. The call starts as `/bin/sh -c 'exec "$@" 2>&1'` through `/usr/bin/env -u PWD -u OLDPWD -u SHLVL`, as the closed-pipe calls do, so the binary keeps the call's pid and group. It passes when a line of that output is a JSON object with the same key and the text after the first such line parses as one JSON value, the data; the two runs' values are not compared, so a CLI whose data or cursor changes between calls still passes. A call that fails is not re-run, since its Error Line comes with no data. This departs from "a dry run without its line is left to `framework-line-first`" (slice 04): a successful dry run without a `dryRun` line is judged by no check, since judging it would fail every non-agentcli dry run that prints none. A known limit: data that is itself a one-line object with that key, printed before the Framework Line, passes.
- **A `write` or `destructive` example that carries `--dry-run` fails `schema` and gets no call** (slice 05, review): a word before any `--` that is `--dry-run` or `--no-dry-run`, or starts with either and `=`, since the kernel takes the last value and `--dry-run --dry-run=false` would run `apply`. `--dry-run false` counts through its `--dry-run` word.
- **Where the testkit adds `--limit 1` or `--wait 0`, it drops the example's own** (slice 05, review): `--limit X`, `--limit=X`, and the same for `--wait`, before any `--`, so each call carries exactly one value, the testkit's. `status --wait 1 d-1 --wait=5` runs as `status --wait 0 d-1`. Like `--confirm` detection this is word-based: a `--limit` that is another flag's value is dropped too.
- **The binary is resolved once, before any call** (slice 05, review): the first word of `command` is made absolute against `cwd` when it holds a `/`, else looked up in the calls' `PATH`, each entry resolved against `cwd`, to the first executable file; with none it stays as given and the spawn fails. Every call, `destructive-guard`'s in the temporary folder too, runs that file. The calls started through `/bin/sh` unset each of `PWD`, `OLDPWD` and `SHLVL` the caller's `env` does not set and set back each it does, through `/usr/bin/env`, so the shell changes none of them.
- **The spawning suites run as the vitest project `spawned`, at most 2 files at once** (slice 05, review): the testkit's tests, the example's conformance test, setup's `real-npm` and `cancel` suites and the kernel's `process.test.ts`, so their deadlines hold on a loaded machine. The unit project runs first. The pre-commit hook runs the unit project and the `spawned` files under `packages/agentcli` and `packages/setup`, since `vitest --exclude` does not reach a project's own `include`. A test whose fake must hit `JOB_WAIT_DEADLINE_MS` makes only that one call slow, and its budget is the deadline, the kill grace and `SPAWN_TEST_MS` for the rest; the test fixture kills each logged call's process group in teardown, so a test that times out leaves no process.
- **`checkConformance`'s options stay `{ command, env?, cwd?, skip? }`** (slice 05 review): the example CLI's test uses `command`, `skip` and `env`, and the how-to, `docs/how-to/check-conformance.md` in the kernel package, documents all four. No per-check switch: a check that cannot pass is a Contract break to fix, and `skip` covers a command the testkit must not run.
- **Setup's `setup` and `update` carry no examples** (slice 05), so their help has no Examples section and a conformance run gives each one bare `--dry-run` call, unless skipped.

### Slices

One ticket each under [issues/](issues/), in this order, with no release between them:

| # | Slice |
|---|---|
| 01 | Package skeleton, peer deps, `test:pack` for kernel + testkit, the spawning runner (minimal env, temporary folder, process group, deadlines, POSIX guard), `skip`, `deadline`, `help`, `stdout-json`, `error-line`, `no-ansi`; kernel: optional `examples` and the bare call; the example CLI's conformance test |
| 02 | `usage-exit`, `stdin-closed`, `pipe-closed` |
| 03 | `internal-error`, `undeclared-code` |
| 04 | `list-limit`, `destructive-guard` with `--confirm` and `dryRun.command` |
| 05 | `job-wait`, `framework-line-first`; how-to for the testkit, README, `ship-a-cli` mentions `skip`, setup's examples dropped; kernel tickets' deferred testkit items closed |

## Testing Decisions

- **What a good test is:** a test calls `checkConformance` as an Author would and asserts on `ran` and `failures`, or on what a fake binary recorded about the calls it received. It never checks the testkit's internals. No test recomputes the expected value with the code under test.
- **Seam:** one, the public `checkConformance`. It is run against two kinds of binary:
  - **The example CLI from source.** Every check passes, and `ran` lists each check the example can exercise. A `TODO_FILE` fixture holds more than one open item, so `list-limit` judges a real page.
  - **Fake binaries written by the tests.** These are small Node scripts that print a fixed agentcli-shaped `--schema`, behave as the test needs, and log each call's argv, env, cwd and stdin. Every check has a fake that breaks it, and the check must fail with the right `check` and `argv`. The logs show what the testkit passes: minimal env, temporary folder, `--dry-run` only on writes, `--wait 0`, no call for a skipped command.
- **Kernel change:** tested at the kernel's existing seams. `createCli` accepts a command without examples. `cli.run([..., "--help"])` and `cli.schema()` leave out examples. A type-level test covers a definition without `examples`.
- **Acceptance:** [behaviours.md](behaviours.md) lists every behaviour v0.1.3's testkit tests pinned, plus the deferred checks and this spec's changes. A slice is done when every line in its groups has a test.
- **Prior art:** `34bc5a1:test/testkit.test.ts`, with its fake-binary generator and call log, and `34bc5a1:src/testkit/conformance.ts`. The setup package's cancel test shows spawning, process groups and descendant cleanup on this kernel.
- **Platform:** the suite runs on POSIX only and has only run on macOS. A spawned test kills its process group in teardown.
- **How slices are built:** test-first (`/tdd`), one behaviour at a time.

## Out of Scope

- docs-lint (`checkDocs`), including `SKILL.md` frontmatter checks: dropped.
- Windows.
- A CLI wrapper or separate binary around `checkConformance`.
- Running a write command for real, or observing state.
- Checks for the output-under-pipes variants that wait on the eval.
- Publishing.

## Further Notes

- The `skip` option exists because a dry run of `setup` or `update` asks the npm registry. If a second reason to skip appears, look again at whether a command should declare that its dry run reaches the network.
- Closing the deferred items means editing kernel tickets 07, 09 and 10 to point here. The docs-lint deferrals in kernel tickets 09, 10 and 11 are closed as dropped.
