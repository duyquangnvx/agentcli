# Deepen modules found by the 2026-11-23 architecture review

## Why

An architecture review of the files that changed most in the last 150 commits found modules whose rules are spread across their callers. Each section below is one candidate, grilled with the Maintainer; its decisions become tickets under `issues/`.

## Hand back a Command Line from one module

The kernel hands a caller a Command Line in six places: a List Command's `next`, a dry run, a read job whose wait ran out, a write job's status call, `ctx.again`, and `ctx.fail({ run })`. Each call site checks the round trip itself, picks its own Error Code and its own renderer, and they disagree: the same failed round trip ends as `OUTPUT_INVALID` with or without `BUG_HINT`, `INVALID_INPUT`, a log line, or `INTERNAL`. A read job checks only after its wait ran out, so the caller waits and then loses the data to a Usage Error.

### Decisions

- Who made the input decides the Error Code. An input the author's code made (a next page's cursor, a write job's status input, `ctx.fail({ run })`) that has no Command Line is the author's bug: `OUTPUT_INVALID` with `BUG_HINT`. An input the caller gave (a dry run, a read job, `ctx.again`) that has none is a Usage Error: `INVALID_INPUT`.
- When the caller's input has no Command Line, the call fails before it does any work where it can: a dry run and a read job fail as `INVALID_INPUT` before `plan` or the first check. `ctx.again` runs after `apply`, so the call keeps its data, drops `next` and logs why.
- The round trip moves into `command-line.ts`: `commandLineIssue`, `roundTrip` and `shellIssue` leave `validate.ts`, which calls the module to check examples.
- `command-line.ts` hands back a Command Line through one function, `handBack(command, input, purpose, carried)`, returning `{ line } | { failure: CliError }`. The purpose is a tagged union, `next`, `resume`, `failRun`, `dryRun`, `wait` or `again`, and decides the renderer (a dry run carries `--confirm`) and the failure's code and hint. Callers only choose to throw the failure or, for `again`, log it and keep the data.
- Examples get their own entry, `exampleCall(command, input) → { line, offered, argv }`, which cannot fail because `createCli` checked them. `render`, `renderConfirmed`, `confirmedLine`, `offeredLine`, `commandLine` and `argvOf` stop being exported from `command-line.ts`.
- `cli.ts` no longer passes `invoke` a `commandLine` callback. The Runtime carries `compiledOf(definition)`, and `invoke` hands back `ctx.fail({ run })` through `handBack` like every other purpose; a definition not in the tree is `OUTPUT_INVALID`.
- No new glossary term and no ADR: the purposes reuse Contract names, and the change is easy to reverse.

## Judge conformance without a process for each case

`packages/testkit/src/conformance.ts` plans the calls from `--schema`, runs them and judges them in one module. Almost every judge is a pure function of a call's `Exited` and the published schema, yet the only way to reach one is `checkConformance`, which spawns a fake CLI per case. On 2026-11-23 the testkit suite took 232 s for 81 tests on a clean `dev`, and a sigterm-grace test failed under load (ticket 04).

### Decisions

- The judges get their own module whose interface is `judge(check, exited, published) → Finding[]`, keyed by `CheckId`, so a test reads `judge("usage-exit", fixture)` in the Finding's own words. Its tests are tables of `Exited` fixtures: behaviour tests at an internal seam of the package, since `checkConformance` stays testkit's only public interface.
- The module holds only the pure judges: `help`, `usage-exit`, the Error Line checks, `list-limit` and the first page, the job's `next`, `dry-run`, `destructive-guard`, `no-ansi` and stdout JSON. Checks that need another call (following `next`, the Framework Line before data, closed pipes, open stdin, sigterm-grace) stay with `checkConformance`.
- Planning (`examplesOf`, `commandRunBy`, `withFlags`) becomes a pure module from the parsed `--schema` to the calls to make and the schema's problems.
- `checkConformance` keeps orchestration: spawning, deadlines, parallelism and summarizing. `call.ts` stays as it is.
- Spawn tests stay only for what needs a process: open stdin, closed pipes, SIGTERM, the deadline, the output limit and following `next`, plus the conformance tests of `examples/todo`, `examples/github` and `auth`.
- The Contract facts the judges use (exit 2 and 143, the grace windows, the failure-class codes, the Framework Line keys before data) move into one testkit `contract.ts`, checked by a test that reads `packages/agentcli/docs/contract.md`: the Contract is the document, and the testkit is its oracle, not the kernel's mirror.
- `framework-line.ts`'s `CommandLine` type becomes `NamedCall`: it is what a `next` or `dryRun` Framework Line names, not a Command Line.

## One set of Skill declaration rules for setup and eval

What makes `agentcli.skills` valid is encoded in setup (`declared.ts`, `skill-issues.ts`) and again in eval (`suite.ts`, `skill.ts`, `refs.ts`), and the copies have drifted: setup rejects `skills/Foo` beside `skills/foo` as one folder name, eval accepts them, though eval's comment says it fails as setup's check does.

### Decisions

- eval checks only the rules that decide whether a Skill installs correctly: each folder name is one path segment not starting with `.`, each path stays inside the package, no two folder names match ignoring case, and each `SKILL.md` is a regular file. The publishing rules (`files` ships the Skill, no `docs` inside a Skill, the folder is not a symlink) stay in setup's `skillIssues`, so a Variant at an older ref is not refused for a rule added after it.
- The rules are shared, not the reading. Setup exports two pure functions, `declaredSkillIssues(skills)` for names, paths and duplicates and `skillFileProblem(skill, kind)` for what a `SKILL.md` is (`file`, `link`, `other` or `missing`). Setup reads kinds with `lstat`; eval reads them from the checkout or from `git ls-tree` for a ref. A reader port was rejected: setup reads synchronously, git asynchronously, and following links out of the package has no meaning in a git tree, so the second adapter could not fill the port.
- eval depends on `@duyquangnvx/agentcli-setup` (`workspace:*`) and drops its own `sharedName`, second `skillNameOf`, `SKILL_FILE` and `skillFileProblem`.

## The command's input owns `--confirm`

A destructive call's `--confirm` is required in `invoke` before input is read, stripped there, then checked against the Target after parsing, while `input.ts` already refuses it from `--input`; the order holds only because `invoke` happens to call them in it. Once the hand-back module renders `--confirm` for dry runs and examples, what remains spread is this runtime check. A separate Target module was considered and narrowed to this: `input.ts` already is the module of a command's input.

### Decisions

- `inputOf` takes the parsed call (values and switches) and owns the whole `--confirm` sequence: `CONFIRMATION_REQUIRED` before reading `--input -`, strip `confirm` from the flags, read and parse, then `CONFIRMATION_MISMATCH`. `invoke` no longer holds `requireConfirm`, `checkConfirm` or the strip.
- `compile` computes the Target `--confirm` repeats once and puts it on `Compiled` as `confirm: { target } | undefined`, with `confirmForm` beside it; `confirmedField` goes. Help's rows stay in `help.ts`, reading `command.confirm`.

## `print` alone points a failure back at a started job

Once a write job's `apply` started a job, every way the call ends must name the status call. Today four places attach it: `failureOf` wraps the error in `JobStarted`, `printData` wraps a printing failure again, `printCancelled` reads `outcome.started`, and the race past the grace sets it on the outcome. A new way for a call to end can forget it. That a usage failure after the start never gets the write command's usage hint holds only because `startedFailure` sets the hint before `failureOf` looks for one.

### Decisions

- `print` applies the way back, from `mode.started`, to every failed and cancelled outcome, a failure in printing included. `JobStarted`, its branch in `classify`, `failureOf`'s `way` and `outcome.started` go. `execute` still learns that a job started and passes it as `mode.started`.
- `print` also decides the usage hint: `Mode` carries the command's usage line, and one rule writes `hint`: a started job's way back (with a retryable failure exiting 1), else the usage line for a usage failure without a hint. `failureOf` only classifies.

## The shared Context is built once

A command's Context and each Resource's share `log`, `fetch`, `signal`, `clock`, `cli` and `fail`, built once in `invoke` and again in `scope`. `plan`'s fetch is made read-only twice: `scope` gates the fetch Resources hold while `plan` runs, and `invoke` wraps `plan`'s own `ctx.fetch`. `RESERVED_KEYS` lists the Context's fields by hand with nothing checking it. Low priority: the gain is locality when the Context grows, not a bug.

### Decisions

- `invoke` builds `shared = { log, fetch, signal, clock, cli, fail }` once and passes it to `inScope`, whose options become `resources`, `replaced`, `env`, `shared` and `cancellation`. `scope.context(uses)` returns the command's Context with its Resources' values; each Resource's Context spreads `shared` too.
- The `fetch` in `shared` goes through the scope's planning gate, and the command's Context uses it, so `invoke` drops `readOnly(ctx.fetch)` around `plan`. ADR 0001's rule is unchanged. A `ctx.fetch` kept from `plan` and called in `apply` now writes, as `apply`'s phase allows.
- A type-level test asserts `RESERVED_KEYS` equals the keys of the Contexts a command receives, `page`, `resume` and `again` included.

## Name the token store

`packages/auth/src/store.ts` exports eight file functions, each taking `(dir, unreadable)`, and the four that write or clear say "Call it while holding the lock" in a comment nothing enforces. `login.ts`, `auth.ts` and `logout.ts` each rebuild the binding of one CLI's store to its folder, lock and failures. Each caller's failures differ (login names `logout`, logout says to remove by hand), so they stay a parameter.

### Decisions

- `openStore(dir, { unreadable, busy }, { clock, signal })` returns the store: `tokens()` and `device()` read, and `locked(work, signal?)` hands `work` the only object that writes or clears (`writeTokens`, `clearTokens`, `writeDevice`, `clearDevice`). Writing outside the lock no longer type-checks.
- logout's repair path belongs to the same store: `inspect()` returns `{ folder, tokens, device, lockDamaged }` without throwing, and `repair()` moves a damaged lock aside and removes a store entry that is not a folder. The store's file layout, its names, lock and guard, lives in one module.
- The lock becomes the store's internal module. `lock.test.ts` keeps testing it at that internal seam, since stale locks, the guard and takeover cannot be staged reliably through `oauth()`; every other test stays on `oauth()`.

## Read an eval run's stream once

`packages/eval/src/stream.ts` matches each Bash tool use to its tool result twice: `readStream` for `Trace.calls` (`ShellCall { command, ran }`) and `bashCallsOf` for the probe (`BashCall { command, result }`). `calls.ts` reads `todo` Command Lines with a grammar of its own that nothing checks against the kernel. Lowest priority: eval is private.

### Decisions

- `Trace.calls` carries `BashCall { command, result }` and `bashCallsOf` goes; the probe reads `trace.calls`. `ShellCall` stays the suite's interface for `observe`, derived in `batch.ts`: `ran` is `!isError` with a result and `null` without one.
- A test reads the `line` of every example in `examples/todo`'s `--schema` through `todoCalls` and expects the command, positionals and flags of the example's input, so a change in how the kernel renders breaks it. The hand-written grammar stays, since the kernel does not export `parse`.

## Order

01 first: 06, 07, 08 and 10 build on it. 02, 03 and 05 are independent of it and of each other. 09 is independent. 04 waits for triage.
