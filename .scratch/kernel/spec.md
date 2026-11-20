# Kernel

Status: ready-for-agent

The kernel rewritten from scratch on the `kernel-rewrite` branch, built straight to the end state the grilled sprint specs describe instead of sprint by sprint on v0.1.3. Grilled 2026-11-18. Domain terms are in [GLOSSARY.md](../../GLOSSARY.md); design vocabulary (module, interface, seam, adapter, depth) is the `codebase-design` skill's. It supersedes [completion/architecture.md](../completion/architecture.md) and builds the kernel parts of the sprint specs listed under Inputs.

## Problem Statement

agentcli's author is a coding agent writing a CLI, and its caller is a coding agent running one. The finished framework is decided across five grilled sprint specs (calling conventions, output under pipes, Target, Resources, Long jobs) and fourteen ADRs, but the v0.1.3 code cannot take them cheaply. It reads a command's kind (List Command or not, its Effect) off the definition separately in six places: the parser, help, `--schema`, validation, the call itself and the input schema. Each sprint adds another such fact: a Target, `uses`, a Job Command. Building on it means six edits per sprint, and each missed one drifts silently, for example help without `--wait` or a parser without `--confirm`. The extensions (setup, testkit, auth) are subpaths of one package and keep their import boundaries only through lint rules. The kernel also lists the CLI's Skills in help and `--schema`. That runs the wrong way, because a Skill is how an agent finds a CLI, not something the CLI points to.

## Solution

Rewrite the kernel on its own branch as one package in a pnpm workspace. It is built test-first in vertical slices, straight to the end state of the decided specs. The one module that knows what the framework adds to a command exists from the first slice: a Compiled command. Every other module reads the Compiled command, so a Target, Resources or a Job Command each land in one place. Setup, the testkit and auth become sibling packages built on the kernel's public entry, ported after it. The Contract that callers see (stdout holds only data, the Framework Line, Exit Classes, global flags) is unchanged except where a decided spec changes it. The kernel stops naming Skills and knows only the CLI's docs.

## User Stories

Author: a coding agent writing a CLI on agentcli. Caller: a coding agent running that CLI. Operator: as in the Glossary. Maintainer: whoever builds agentcli itself.

### Defining commands

1. As an author, I want to define a command once, with its input, output, Effect, examples and code, so that parsing, help, `--schema` and the call all come from one definition.
2. As an author, I want a mistake in a command definition reported by `createCli` on the first run, with every issue at once, so that I fix them in one pass.
3. As an author, I want a type error when I give a `read` command `plan` or a `write` command `run`, so that a dry run cannot be skipped by accident.
4. As an author, I want each input field to become a `--kebab-case` flag, and chosen fields to be passable positionally, so that the call reads naturally.
5. As an author, I want examples typed against the input and rendered as Command Lines, so that an example can never show a call that does not parse.
6. As an author, I want a field that looks like a credential to be rejected from input, so that secrets go through the environment and not the Command Line.
7. As an author, I want to declare a List Command with `list: { limit }`, so that `--limit`, `--cursor` and `next` come from the framework.
8. As an author, I want to return `ctx.page(items, cursor)` when more items remain, so that the caller gets a `next` that is guaranteed to parse.
9. As an author, I want to declare a Target field on a `write` or `destructive` command, so that a destructive call needs `--confirm` naming it.
10. As an author, I want to declare a read job with `job: { done }`, so that the framework polls with backoff and I write only one check.
11. As an author, I want a write job's `apply` to return `ctx.resume(statusInput)`, typed by the status command's input, so that the write's output is the status command's by construction.
12. As an author, I want to declare a Resource with its own env, Error Codes, dependencies, `create` and `dispose`, so that a shared client is built and released in one place.
13. As an author, I want a command to list the Resources it uses and get each as a typed field of its Context, so that a reader of the command file sees what it depends on.
14. As an author, I want a Resource's env and Error Codes joined into each command that uses it, so that `MISSING_ENV`, help and `--schema` stay per command.

### Failing

15. As an author, I want one way to fail, `ctx.fail(code, message, { hint?, details?, run? })` with the code typed from my declaration, so that a failure's Exit Class is stated once.
16. As an author, I want a `CliError` thrown from a shared helper or a Resource to take its Exit Class from the running command's declaration, so that helpers need no exit codes.
17. As an author, I want a code I forgot to declare reported as `INTERNAL` naming it, so that I see the omission on the first run.
18. As an author, I want a hint's `run` to name a command and typed input that the framework renders, so that a renamed command is a type error rather than a stale hint.
19. As a caller, I want every failure to end stderr with one Error Line carrying code, message, hint and `retryable`, and stdout empty, so that I can branch on a failure without parsing the data.
20. As a caller, I want the exit code to be the Exit Class (0, 1, 2, 3, 4, 5), so that I can branch before reading anything.
21. As a caller, I want a usage failure's hint to give the command's usage line and where to find its help, so that I can correct the call in one step.
22. As a caller, I want an unknown flag or command to suggest the close spelling or the synonym the CLI uses (`--limit` for `--max`, `--json` for `--format`, `--confirm` for `--yes`), so that I don't guess.

### Calling

23. As a caller, I want a successful call to print its data alone, as one JSON value on stdout, so that `| jq` and `$(…)` work.
24. As a caller, I want the Framework Line (`next`, `dryRun`, `error`) written before the data and after every log line, so that `2>&1 | head -c N` and a head-only preview keep it.
25. As a caller, I want piped output to be JSON with no ANSI, and a TTY to get the command's human rendering, so that one definition serves both.
26. As a caller, I want to pass nested input as `--input @file.json` or `--input -` with flags winning over it, so that I avoid shell-quoting JSON.
27. As a caller, I want `--fields a,b.c` to project the result, and an unknown field rejected before the command runs, so that a typo costs no call.
28. As a caller, I want a List Command bounded by default, and `next: { command, cursor }` to fetch the rest, so that a long list never floods my context.
29. As a caller, I want `--dry-run` on any `write` or `destructive` command to report what would change and hand back the exact call to run, so that I act on a preview I can trust.
30. As a caller, I want a `destructive` call to require `--confirm <Target>` matching what the dry run named, so that a wrong Target or a habit-typed `--yes` cannot delete anything.
31. As a caller, I want no hint, `next` or error to hand me a ready-to-run destructive call, so that only a dry run's line carries `--confirm`.
32. As a caller, I want a Job Command to wait until done by default, up to 600 s, and `--wait` to lower that, so that one call usually finishes the job.
33. As a caller, I want a job whose wait ran out, or that was interrupted, to print its latest status with `next` naming the status command and exit 0, so that I never lose the job.
34. As a caller, I want a request the server never answered to fail as `UNAVAILABLE` (safe to re-run) or `UNANSWERED` (may have applied), so that I know whether re-running could apply it twice.
35. As a caller, I want `Retry-After` turned into `details.retryAt` and named in the hint, so that I wait the right time.
36. As a caller, I want a closed pipe (`| head`) to end the call quietly, with no stack trace and the call's own exit code, so that truncating output is safe.
37. As a caller, I want `--input -` without piped stdin to fail at once, so that a call never hangs waiting for a terminal.
38. As a caller, I want SIGINT or SIGTERM to cancel requests in flight and release Resources within a grace period, so that a stopped call cleans up.

### Discovering

39. As a caller, I want root `--help` to list commands with their Effect marks, the output contract, exit codes, environment and docs, so that one read tells me how to call the CLI.
40. As a caller, I want command help with usage, flags, defaults, environment, Error Codes and runnable examples, so that I can call it right the first time.
41. As a caller, I want `--schema` to describe the same as help, as JSON Schema with examples as `{ line, argv }`, List, Target and job marks, so that tools and the testkit read it.
42. As a caller, I want `--help`, `--schema` and `--version` to work with no environment and no network, so that I can discover a CLI before configuring it.
43. As a caller, I want root `--help` and `--schema` to name the CLI's docs folder and its files, so that I can read the workflows once I am using the CLI.

### Environment and configuration

44. As an author, I want to declare env per command, so that a variable only one command needs never blocks the others.
45. As a caller, I want every missing or invalid variable reported together, never echoing a value, so that I fix the environment in one step without leaking secrets.
46. As an Operator, I want variables read from an env file in the CLI's config folder, with the process environment winning, so that I configure a machine once.
47. As a maintainer of an extension package, I want the kernel to export `configDir`, so that setup's record and auth's tokens live in the same folder as the env file.

### Package metadata

48. As an author, I want `createCli({ name, packageDir })` to read the version and docs folder from `package.json`, so that they are declared once.
49. As an author, I want a docs folder that is missing, or not in `files`, reported by `createCli`, so that a published CLI never points to docs it lacks.
50. As an author, I want commands to get `ctx.cli` (`name`, `version`, `packageDir`, `docs`), so that a command such as `setup` knows what it is running from.
51. As an author, I want the kernel to ignore `agentcli.skills`, so that Skills stay the setup package's concern and the CLI never points an agent to its own Skill.

### Testing a CLI

52. As an author, I want `cli.run(argv, { env, stdin, fetch, signal, resources })` to run a call in-process and return its exit code, streams, data, error, `next` and `dryRun`, so that I test commands without spawning.
53. As an author, I want `replace(resource, fake)` to swap a Resource in a test, type-checked against `create`, so that tests need no real database or token.
54. As an author, I want a fake `fetch` and a fake clock through the same options, so that a 600 s job and a flaky server run instantly in a test.

### Building agentcli

55. As a maintainer, I want the kernel in its own package, and setup, testkit and auth as sibling packages that import only its public entry, so that the package boundary enforces what lint enforced before.
56. As a maintainer, I want every workspace package released together under one version, so that the extensions move in lockstep with the Contract.
57. As a maintainer, I want the example CLI as a workspace package running on the kernel's source with no build, so that `pnpm example` checks a change at once.
58. As a maintainer, I want the behaviours the v0.1.3 tests pinned kept as an acceptance list, so that the rewrite drops none by accident.
59. As a maintainer, I want the rewrite on its own branch with the old code frozen, so that nothing is built twice.

## Implementation Decisions

### Scope

The kernel is everything a CLI needs to run one call to the Contract: defining commands and Resources, compiling them, parsing the Command Line, input, environment, scope (Resources, cancellation), job polling, Error Codes and Exit Classes, output and the Framework Line, help and `--schema`, `ctx.fetch`, `openFile`, `--fields`, and `createCli`/`run`/`main` with EPIPE-safe writes.

Not part of the kernel: `setup` and the Skill sync (Sprint 2b), the conformance testkit and docs-lint (Sprints 1, 2), `auth` (Sprint 8) and the eval (Sprint 3). They are deleted on the branch and ported later as sibling packages built on the kernel.

### Inputs

The kernel is the union of these decisions. They are not reopened. A decision is reopened only where the rewrite exposes a contradiction or a design narrowed to one case, and the change is written into this spec with its reason.

- [calling-conventions](../calling-conventions/spec.md): `ctx.fail`, `UsageError` dropped, `CliError` without `exitCode`, `run` hints, `--input` never shown inline. Its "Compile once" ticket is the Compiled command below.
- [output-under-pipes](../output-under-pipes/spec.md), the decided half only: the Framework Line before data. The `needs-info` variants (log silence, NDJSON) stay out until the eval runs.
- [target](../target/spec.md): `target`, `--confirm <value>`, the `dryRun: { command }` line, `output` required on writes.
- [resources](../resources/spec.md): `defineResource`, `uses`, `replace`, scope, signal, cancellation grace.
- [long-jobs](../long-jobs/spec.md): read and write jobs, `--wait`, `next: { command, cursor? }`.
- [testkit](../testkit/spec.md), "Framework changes" only: EPIPE dropped, `list: { limit }` and examples as `{ line, argv }` in `--schema`, and `render` never adding a confirmation flag. `--schema` stays what the testkit and docs-lint packages read.
- [skills](../skills/spec.md), the kernel part only, narrowed as under Package metadata.
- ADRs 0001–0014, with 0014 amended and 0015 added by this spec.

### Author API

The names and shapes stay: `createCli`, `defineCommand`, `defineResource`, `CliError`, `plan`/`apply`, `--input`. They change only where an Input spec says so, or where building the kernel shows a reason, and each such change is recorded here with that reason. The project is greenfield, so no shim keeps an old shape.

Changes and clarifications so far:

- **`ExitCode` is no longer exported** (slice 02). With `CliError` losing `exitCode` and `UsageError` gone, no author code needs the numbers: `errors` names each Exit Class, and a test compares `exitCode` with the number the Contract fixes.
- **`RunResult.data` is `unknown`, not `any`** (slice 02). `any` broke the no-`any` rule to spare tests a narrowing; `toEqual` needs none, and a test that reads a field narrows it as any other caller does.
- **A `CliError` from a helper can still be built with `new CliError(code, message, { hint, details, cause })`** (slice 02); `ctx.fail` is its typed spelling inside a command. Which one raised a framework code is kept by the Errors module, so an author's `new CliError("UNKNOWN_FLAG")` is undeclared and fails as `INTERNAL`, not as the framework's usage error.
- **`ctx.fail`'s `run` names the command by its definition, not its path** (slice 03): `ctx.fail("GONE", msg, { run: { command: list, input: { all: true } } })`, with `input` typed by that command's input (`FailOptions<I>`, exported). A path string would need the tree's type to be checked; the definition is checked by import, so the hint follows a rename of the path for free. A definition the CLI's tree does not hold fails the call as `INTERNAL`, so the author sees it on the first run. Only `ctx.fail` takes `run`: a `CliError` built in a helper has no tree to render against.
- **`--version` answers only at the root or a group** (slice 03), so `todo --version list` fails as `UNKNOWN_FLAG`, as `todo list --version` does, and prints the version as one JSON string piped (`"1.2.3"`), the bare version on a TTY. v0.1.3 took it on every command and printed `{ name, version }`; the spec's "one string" settles the shape, and on a command it would answer a question the command does not own.
- **`Context<R, V>` takes the parsed env type `V`, and a command without `env` gets `ctx.env` with no index signature** (slice 04). `EnvOf<E>` (exported) maps an env schema to `V` and drops the `Record<string, never>` an empty `z.object({})` gives, so reading an undeclared variable is a type error rather than a `never`, as the resources spec decided. `V` is a type rather than the schema so a later slice can join Resources' variables into it.
- **`cli.run`'s `stdin` is a string** (slice 04), the whole of what `--input -` reads; v0.1.3 also took a function. Reading lazily matters only to `main`, which reads `process.stdin` itself, so a test never needs one.
- **`cli.run` reads an env file only when `envFile` is passed, and its `env` defaults to empty** (slice 04), as ADR 0005 has it: a default under the home folder would let a developer's own `~/.config/<name>/.env` change a test's result. `main` passes `configDir(cli, process.env)/.env`, and a test of that path stubs `XDG_CONFIG_HOME` and calls `main`.
- **`configDir(cli, env)` takes `{ name }` and the variables, and finds the home folder itself** (slice 04), so an extension package passes `ctx.cli` and the variables it was given, without reading the home folder itself.
- **`defineCommand` returns the definition's own kind, `ReadDef & { kind }` or `ListDef & { kind }`, and `Command` is their union** (slice 05). Returning the union would make `{ ...listCommand, examples }` and `{ ...readCommand, examples }` fail to type-check, since TypeScript could no longer tell which overload the spread object fits. `ListDef`, `ListContext`, `ListInput` and `Page` are exported types, so an author can annotate a helper that builds a page.
- **`next` is `{ command, cursor? }`, `command` first, and `RunResult.next` is the exported `Next`** (slice 05), as ADR 0012 has it, so ticket 10's job continuation adds a `next` without a cursor and without a new type.
- **`ctx.fail`'s `run` names a List Command with the command's own input, without `limit` or `cursor`** (slice 05). A hint points at the start of a list; a page is reached through `next`.
- **`apply` is a function-typed property whose `changes` parameter is `NoInfer<C>`, so `plan`'s return type alone gives `C` and `apply` is checked strictly against it** (slice 06). An `apply` annotated with another type, or a narrower one that a method's bivariant parameter would let through, is a type error at `apply`, and `apply`'s parameter needs no annotation. The tree's `Command` type holds write commands through a method-typed `apply(changes: unknown)`, whose bivariance lets every `WriteDef` fit without `any`. `WriteDef` is exported beside `ReadDef` and `ListDef`, and `defineCommand` returns it.
- **A write definition the types would reject is a `createCli` issue** (slice 06): one without `output`, one with `run` or without `plan` and `apply`, and an `effect` the kernel does not know. v0.1.3 failed such a call at run time; ADR 0002 puts every authoring mistake in `createCli`, and a definition from JavaScript reaches it untyped.
- **`RunResult.dryRun` is the exported `DryRun`, `{ command }`** (slice 06), as the target spec decides, so ticket 07 adds `--confirm` to `command` without a new type.
- **`target` is typed `TargetOf<I>`, the input's required, non-nullable keys, not every key** (slice 07). The target spec says "a key of the input"; the `createCli` rules for an optional, defaulted or nullable Target can be caught at the definition, so they are. Object and JSON fields, `.catch()` and `.prefault()` stay `createCli` issues only. `TargetOf` is exported.
- **`WriteDef` takes the effect as a type parameter, `WriteDef<I, O, R, E, C, F>`, and one `defineCommand` overload serves `write` and `destructive`** (slice 07), with `target` required when `F` is `"destructive"`. The effect part distributes over `F`, so a definition whose `effect` is typed `"write" | "destructive"`, or a value typed `WriteDef<…>` with the default `F`, is a discriminated union that must still name its target. A fourth overload made TypeScript report only the last overload's error for a call no overload fits, which moved type errors off the property at fault. `ChangeEffect` is exported.
- **`plan` never sees `confirm`** (slice 07). `--confirm` is compared with the Target and stripped before `plan` runs, so `plan`'s input is the author's input type. It comes only from the flag: a `confirm` key in `--input` fails as `UNKNOWN_FLAG` (the Compiled command's `flagOnly`), rather than being dropped silently, and a framework field (`confirm`, `limit`, `cursor`) is never a positional, a `createCli` issue.
- **A dry run renders an array Target's `--confirm` as repeated flags**, `x remove 3 4 --confirm 3 --confirm 4` (slice 07), as every other array flag renders; `--confirm 3,4` parses to the same value.
- **`ReadDef`, `ListDef` and `WriteDef` take the command's `uses` as their last type parameter, `U`** (slice 09): `ReadDef<I, O, R, E, U>`, `ListDef<I, O, R, E, U>`, `WriteDef<I, O, R, E, C, F, U>`, defaulting to no resources. `ctx` is `Context<R & the resources' errors, EnvOf<E> & the resources' env> & { [key]: value }`, so `ctx.env` and `ctx.fail` cover what the used resources declare, transitively, as the resources spec joins them. A tree's `Command` holds any `uses` with `Context` alone, so no index signature reaches `ctx`. `Resource<T, V, R>`, `ResourceDef`, `ResourceContext`, `DisposeContext`, `Uses`, `Replacement` and `ValueOf` are exported types; `EnvOf` moved to the Resource module, so the Command module imports it rather than the reverse.
- **A resource's `ctx.fail` takes `run`, as a command's does** ([auth-package spec](../auth-package/spec.md), slice 01; slice 09 had left it out). The hint renders against the tree of the call that created the resource, so a resource can name a command, such as `login`, by its definition.
- **`RunOptions.signal`'s abort reason names the signal** (slice 09): `"SIGINT"` exits 130, any other reason 143, as SIGTERM does. A string, not an Error, because it is what `fetch` rejects a cancelled request with, and the framework compares it by identity to tell a cancellation from another failure.
- **A call cancelled before its command starts creates nothing further and does not start the command** (slice 09): the scope checks the signal before each `create` and once after the last, and returns 130 or 143 at once, with what was created disposed. The resources ticket's line "`create` receives an already aborted signal when the call was cancelled before it" contradicts the spec's "a signal before or between `create` calls starts no further `create`"; the spec wins, and a `create` running when the signal fires sees `ctx.signal.aborted`.
- **One variable has one JSON Schema across the whole tree** (slice 09), not only within a command's join: the check that compared descriptions across commands now compares JSON Schemas, since the env file and help describe one variable once. Two commands declaring `TOKEN` with `.min(10)` and without it is a `createCli` issue.
- **A resource is named in logs by the `uses` path that first reached it** (slice 09), `"repo.db"` for the `db` that `repo` uses: a definition has no name of its own, and the path is what the author typed. `dispose`'s `signal` aborts when its own grace runs out.
- **`main()` ends the process with `process.exit(exitCode)` once its output is flushed** (slice 09 review), whatever the outcome: a `dispose` past its grace, a cancelled command or a timer it left would otherwise keep the process alive after the call ended. `cli.run` never exits. Waiting for output to flush is bounded by `FLUSH_GRACE_MS` (500 ms), so a parent that never reads stderr cannot hold the call, and a signal during that wait exits 130 or 143. The abort grace starts when the signal arrives, whatever the call is doing: reading `--input -` or the env file stops on the signal and exits 130 or 143. A `create` that settles after the grace has its value disposed, and its logs are dropped, since they would follow the call's end.
- **A read job is a `ReadDef` with `job: { done }`, and a write job is a `WriteDef` with `job: { resume }`; neither has its own `defineCommand` overload** (slice 10). With more than three overloads, TypeScript reports a call that fits none at the call instead of at the property at fault (slice 07). So `ReadDef` gains an optional `job`, and `WriteDef` gains a last type parameter `S`, the status command's input, `never` for a write that is not a job: `WriteDef<I, O, R, E, C, F, U, S>`. `S` decides whether the definition declares `output` or `job.resume`, and whether `apply` gets `ctx.resume` and returns `Resume`. `defineCommand` returns `WriteDef<…, NoInfer<S>>`, since `S` would otherwise be inferred from where a tree places the result and turn every write into a job.
- **`job.resume` is typed as any read command, not as a read job** (slice 10). `done` is a callback typed from its context, so whether a definition has `job` cannot be inferred and kept in `defineCommand`'s result. A `write`, `destructive` or List Command in `resume` is a type error. A plain read command is a `createCli` issue, which the long-jobs spec already lists.
- **A read job's `examples` take its own input, without `wait`** (slice 10), since `ReadDef` types its examples by `I`. A write job's examples are typed the same way. `--wait` is a caller's choice, not part of a command's typical call.
- **`apply` of a write job gets the write job's own `ctx.env`, `ctx.fail` codes and `uses`, not the status command's** (slice 10). At run time the codes and env are joined, so the status command's errors classify on the write job. A write job that throws the status command's code declares it as well.
- **`RunOptions.clock` is the exported `Clock`, `{ now(), sleep(ms, signal) }`** (slice 10), the clock seam the Testing Decisions name. `sleep` settles early when the signal aborts, so the system clock leaves no timer behind a cancelled wait.
- **After a write job's `apply` started the job, a failure that would be `retryable` exits as `failure`, with the way back as its only hint** (slice 10). `retryable` and `UNAVAILABLE`'s "Re-run the same command later." would lead the caller to re-run the write and start a second job, which the resources spec's Cancellation rules out. Any other failure keeps its hint and gains `The job was started; check on it with: <status command>`.
- **Once a write job's `apply` returned `ctx.resume`, one guard in the CLI module points every ending back at the job** (slice 10 review): a failed check, a failure in printing (data JSON cannot hold, a throwing `render`), a `ctx.resume` input the status command rejects, and the abort grace running out. The way back is the status command's rendered call, or, when that cannot be rendered, its path in the hint and the input in `details.job`. The grace case writes a `CANCELLED` Error Line before exiting 130/143, the one exception to "no Framework Line"; `CANCELLED` is not in `FRAMEWORK_ERRORS`, since its exit code is the signal's, but an author may not declare it.
- **`Resume<S>` is nominal** (slice 10 review), through a private member, and carries the status command's input type, so only `ctx.resume(input)` makes what a write job's `apply` returns.
- **No check after the first starts at or after the deadline** (slice 10 review), even when a sleep ends late; the first always runs, so `--wait 0` is one check. The last sleep is still clipped to the time left, so the call ends at the deadline.
- **`examples` is optional, and a command without any is no `createCli` issue** ([testkit-package spec](../testkit-package/spec.md), Kernel change; ADR 0002 amended). It was a non-empty tuple, which forced meaningless examples on commands with no input, such as `setup` and `update`. Each example given is still checked against the input schema and its rendered Command Line. Help leaves out the Examples section, `--schema` the `examples` key, and the Compiled command's `examples` is optional, for a command without any.
- **`isShipped(path, files)` is exported** (setup-package slice 03): whether npm ships `path`, relative to the package root, by `package.json` `files` (`undefined` when it has none): an entry equal to it or a folder above it, any glob, or no `files` at all. It normalizes `./` and a trailing slash on both sides. The setup package's `skillIssues` checks Skill paths by it, so the kernel's docs check and setup's Skill check cannot drift, as with `configDir`.
- **`configDir(cli, env)` reads `HOME` from `env` before the user's home folder** (setup-package slice 03 review): `$XDG_CONFIG_HOME/<name>`, else `$HOME/.config/<name>`, else `os.homedir()/.config/<name>`. A test that points `HOME` at a scratch folder through `cli.run`'s `env` then keeps an extension's files there too, and setup needs no fallback of its own.
- **A read job whose `next` cannot be rendered fails as `INVALID_INPUT`**, as a dry run does (slice 10): the call came from the caller's input, such as a NUL in `--input`. A write job whose `ctx.resume` input fails the status command's schema or round trip fails as `OUTPUT_INVALID`, a bug in the CLI.
- **`ctx.again(output)` on `apply` of a non-job `write` command, returning the nominal `Again`** ([auth-package spec](../auth-package/spec.md), slice 01): the data is `output`, checked against `output`, and `next` repeats the call from its input. On a TTY the line reads `waiting:`. `AgainContext<O>` and `Again` are exported as types, as `ResumeContext` and `Resume` are.
- **`ctx.clock` on every Context and the ResourceContext, and `Clock.now()` in epoch milliseconds** (auth-package slice 01): the system clock reads `Date.now()`, so a time written by one process is read by another; a Job Command's wait still measures on a monotonic clock unless `cli.run` was given one. `clock` is a reserved `uses` key, and `DEFAULT_WAIT_S` is exported.

### Layout

The repo is a pnpm workspace ([ADR 0015](../../docs/adr/0015-the-kernel-is-one-package.md)).

- **The kernel package**, `@duyquangnvx/agentcli`, has no subpath exports. Its public entry exports `createCli`, `defineCommand`, `defineResource`, `replace`, `CliError`, `configDir` and the types.
- **The example CLI** (`todo`) is a private workspace package that depends on the kernel the way a real CLI does.
- **Setup, testkit and auth** come later as sibling packages that import only the kernel's public entry. The eval comes later as an unshipped workspace folder.
- **Shared tooling:** lint, hooks and tests run from the workspace root. Each publishable package has its own build config and its own packed-install test. `pnpm check` keeps its meaning across the workspace.
- **Running on source:** the kernel declares a `source` export condition that points at its TypeScript entry. The example, the tests and `pnpm example` resolve it, so nothing needs a build to run.
- **No core/CLI split:** with one transport, that seam would have one adapter. Split when a second transport for the same Command is real, such as MCP.
- **Rules inside the kernel:** only the CLI entry module touches `process`, and no module imports one that imports it back.

The kernel's modules, by responsibility:

| Module | Owns |
| --- | --- |
| Command | `defineCommand`, the definition and Context types: the author's surface |
| Resource | `defineResource`, `replace` |
| Compile | The Compiled command: the fields the framework adds, the joins, the authoring rules of List, Job, Target and `uses` |
| Validate | Rules about the tree, positionals, env naming and examples, and the render→parse round trip of examples |
| Command Line | Resolve, parse and render, from a Compiled command to words and back; never renders `--confirm` |
| Input | Flags and `--input` merged; one `INVALID_INPUT` with every issue |
| Env | The joined environment from the process and the env file |
| Invoke | One call, step by step (One call, below) |
| Scope | Resources created in order, the signal, dispose in reverse under grace |
| Job | Polling a check until done, the deadline or the signal, on an injected clock |
| Errors | `CliError`, the framework's codes, classifying a thrown error against the Compiled command's codes |
| Output | Turning an Outcome into the Framework Line, the data and the exit code; the output contract text |
| Help | Help text and `--schema`, both from the Compiled command |
| Package | `package.json` metadata: version and docs |
| Config folder | `configDir` |
| Fetch, Files, Fields, Schema | `ctx.fetch` (ADR 0004), `openFile`, `--fields`, JSON Schema |
| CLI | `createCli`, `run`, `main`: signals, EPIPE-safe writes |

### Compiled

`createCli` compiles each command once into a Compiled command. It is the one place that knows what the framework adds to a command. Every other module reads it and never branches on a definition field. Its shape was agreed while grilling:

```ts
type Shape =
  | { kind: "read" }                                        // run
  | { kind: "list"; limit: number }                         // run, ctx.page
  | { kind: "readJob"; done: (status: unknown) => boolean } // run again with backoff until done
  | { kind: "write" }                                       // plan → dry run | apply
  | { kind: "writeJob"; resume: Compiled };                 // plan → dry run | apply → ctx.resume → poll
```

- **Runners:** each `Shape` kind has one runner, so the call is a single switch on the kind.
- **Effect and Target:** `effect` (`write` or `destructive`) and `target` sit beside `Shape`, not in it. Both appear only on `write` and `writeJob`, and `target` is required when `destructive`. `write` and `destructive` run the same way and differ only in the gates.
- **Contents:** besides its definition, path and `Shape`, a Compiled command holds:
  - the input it is called with (its own fields plus `limit`/`cursor`, `confirm` or `wait`) and which of those fields the framework owns
  - its joined env and Error Codes: its own, plus every used Resource's transitively, plus `resume`'s for a write job. The env is `{ schemas, variables }`: each declaration's schema, parsed on its own so a refinement across its variables keeps working, and every variable once for help, `--schema` and the env file check. Joining a Resource's or a `resume`'s env appends its schema
  - its Resources, in creation order and deduplicated by definition
- **Compiling:** compilation is pure and cached per command. It returns the Compiled command or its authoring issues. It needs the tree only to check that a `resume` is a read job in it.
- **Write jobs:** a write job's env, Error Codes and Resources join its `resume`'s. One scope serves both, and a missing variable fails before `apply` starts the job.

### One call

1. `main` turns SIGINT and SIGTERM into an abort signal and drops writes that hit EPIPE.
2. `run` resolves the command path, parses the words and answers `--help`, `--schema` and `--version`.
3. **Gates, before input:** `--dry-run` on a `read` command is rejected; a missing `--confirm` on a `destructive` command fails.
4. **Input:** flags and `--input`, parsed against the Compiled input.
5. **Confirm:** `--confirm` must deep-equal the Target, else `CONFIRMATION_MISMATCH`.
6. **Environment:** the Compiled env; the env file is read only when it is non-empty.
7. **Open scope:** the Compiled Resources are created, skipping replaced ones and stopping on the signal.
8. **Runner by `Shape` kind:** `read` and `list` run once (`list` may return `ctx.page`). `readJob` polls `run` until `done` under `--wait`. `write` calls `plan` with a read-only fetch, then returns the dry run or calls `apply`. `writeJob` does the same, then follows `ctx.resume` into the status command's polling.
9. **Conform:** the output schema, the list limit, and `next` rendered by the Command Line module.
10. **Close scope:** dispose in reverse order, each within `DISPOSE_GRACE_MS`.
11. **Classify:** a `CliError`'s code gets its Exit Class from the Compiled command's codes; an undeclared code becomes `INTERNAL`.
12. **Print:** logs, then the Framework Line, then the data on stdout, then the exit code.
13. **Cancellation:** the call ends with its own outcome within `ABORT_GRACE_MS` of a signal, or else exits 130/143 with no Framework Line. The one exception: once a write job's `apply` started a job, the call still ends stderr with an Error Line, `CANCELLED`, whose hint names the status command, so a caller never loses the job.

The Outcome is a tagged union that only the Output module prints: done (data, optional `next`), dry run (changes, command), failed (error), cancelled (signal), or help (text printed as is in both modes, exit 0).
- **`CliConfig` is `{ name, commands }` with exactly one of `version` or `packageDir`** (slice 11), a union whose other key is `never`, so passing both or neither is a type error. `CliInfo`, what `ctx.cli` holds, is exported.
- **`ctx.cli` is on a command's Context, not on a resource's** (slice 11), as the spec names it. A resource that needs the config folder, such as auth's tokens, gets it when an extension package asks for it.
- **A `package.json` that is missing, not JSON or without a `version` is a `createCli` issue**, listed under `Invalid package.json:` with the docs issues and after the command issues, naming the file (slice 11). It is input at the boundary, so it fails with a clear line rather than a stack; a read error other than a missing file still throws.
- **The docs folder's files and headings are read once, by `createCli`** (slice 11), so help and `--schema` print compiled data. Only root help and root `--schema` name the docs; a group's do not.
- **No phase starts once the call is cancelled or its scope is closing** (final review): the scope's `proceed()` is checked between `plan` and `apply`, and between a write job's `apply` and its first check, so a `plan` that settles after the signal, even past the grace when the scope is disposed, never reaches `apply`. Between checks the poll already stops on the signal. A call stopped this way exits 130 or 143, with a `CANCELLED` Error Line when a write job's job was started. This narrows slice 09's "a call that ends within the grace keeps its outcome" to a phase that was already running.
- **A write job's way back is recorded as soon as `apply` returns `ctx.resume`** (final review), as the status command and the raw input, before the input is checked or rendered, and replaced by the rendered call once that succeeds. So a status input whose transform throws still fails with the way back.
- **`--confirm` always takes a value, whatever the Target's type** (final review): a boolean Target is confirmed with `--confirm true` or `--confirm false`, never `--confirm` alone or `--no-confirm`, and a dry run hands it back that way. A switch would let `--enabled --confirm` confirm without repeating the Target, which is the point of `--confirm`.
- **A rendered Command Line never drops a field the caller or the example's author gave** (final review), even one equal to its default; only fields absent from the given input are left out. A default captured when `createCli` ran is not the default when the call is repeated, as with `.default(() => …)`.
- **An input schema that accepts unknown keys is a `createCli` issue** (final review): `z.looseObject()`, `.passthrough()` and `.catchall()`. Every input key is a declared field with a flag, so a Command Line can carry the whole input and `--input` accepts what the flags do.
- **`CliConfig.description` and `cli.schema()` stay** (final review), as v0.1.3 had them: the description follows the name and version on root help's first line and is in every group's `--schema`, and `cli.schema()` returns what root `--schema` prints, typed as the exported `CliDescription` rather than `unknown`. The rewrite had dropped both with no reason recorded.

### Package metadata

A Skill is how an agent finds the CLI, never the other way round. Once an agent is calling the CLI, the Skill's first job is done, and the workflows it then needs come from the docs. So the kernel knows docs and nothing about Skills ([ADR 0014](../../docs/adr/0014-a-cli-ships-a-folder-of-skills.md), as amended).

- **Reading `package.json`:** `createCli` with `packageDir` reads `version` and `agentcli.docs` from it. With `version` instead, it reads nothing.
- **Docs issues:** `createCli` reports, with the other issues of ADR 0002, a malformed `agentcli.docs`, a docs folder that does not exist, and a docs path missing from `files`.
- **Skills ignored:** `createCli` ignores `agentcli.skills`; the setup package reads and checks it.
- **Help and `--schema`:** root `--help` ends with the docs folder and its top-level files, and root `--schema` has `docs: { path, files }`. Neither lists Skills, and root `--help` shows no stale-Skills notice.
- **`ctx.cli`** is `{ name, version, packageDir, docs }`.
- **`configDir(cli, env)`** is public. It returns `$XDG_CONFIG_HOME/<name>` when that is set and not empty, else `$HOME/.config/<name>`, with `os.homedir()` when `HOME` is unset or empty. The env file (ADR 0005) lives there, and later setup's record and auth's tokens; each file's format belongs to the package that writes it.

### Framework flags

Each flag answers one question. None of them is a command, so the Command Tree's names stay the author's.

| Flag | Answers | Behaviour |
| --- | --- | --- |
| `--help` | What can I call, and how | Static, from the Compiled commands; no network or environment needed; exit 0 |
| `--schema` | The same, for a machine | Static, from the same Compiled commands as help |
| `--version` | Which version is installed | Static, one string |

A `doctor` command would answer why this machine fails: missing variables, an expired token, stale Skills. Most of that state belongs to the extensions, and the kernel already names every missing variable on each call (`MISSING_ENV`). It is in Further Notes.

### Branch and release

- **Branch:** `kernel-rewrite` is cut from `dev`. Until it merges, `dev` and `main` (v0.1.3) stand still. No sprint lands on the old code, and the unmerged `t3/*` branches on setup and Skills are frozen until they are ported into the setup package.
- **Release:** nothing is published from the branch. After the merge is approved, the release is `0.2.0`, one version for every workspace package. Running it is the user's call.
- **CHANGELOG:** one `## Unreleased` entry per slice that a caller or author notices, written against v0.1.3.

### Slices

One ticket each under [issues/](issues/), in this order. Each runs end to end, from `defineCommand` to stdout and the exit code.

| # | Slice | Behaviour groups |
| --- | --- | --- |
| 01 | Workspace skeleton: old code and tests deleted, empty kernel, `pnpm check` green | — |
| 02 | A `read` command: compile, flags and positionals, `run`, JSON stdout, Error Line, Exit Classes, `ctx.fail`, undeclared code as `INTERNAL`, `ctx.log` | Errors; Output; Command Line (flags, positionals); createCli issues (tree, positionals, examples) |
| 03 | Help, `--schema`, `--version`, usage errors with "did you mean" | Help and --schema; Command Line (unknown flags and commands) |
| 04 | `--input`, `--fields`, env and the env file, `configDir` | Input; --fields; Env and env file |
| 05 | List Commands | List Commands |
| 06 | `write`: `plan`/`apply`, dry run with `dryRun.command`, read-only fetch in `plan` | Write commands and dry run |
| 07 | `destructive` and Target: `--confirm` | Write commands and dry run (Target lines) |
| 08 | `ctx.fetch` and `openFile` | ctx.fetch and openFile |
| 09 | Resources, scope, signal and cancellation, EPIPE, Framework Line before data | Process behaviour |
| 10 | Job Commands | — (long-jobs spec) |
| 11 | Package metadata: `packageDir`, docs, `ctx.cli` | Package metadata |

## Testing Decisions

- **What a good test is:** a test checks what a caller or author can observe, such as the exit code, stdout, stderr, the Framework Line, `RunResult`, a type error at the definition, or a `createCli` issue. It never checks a module's internals, so a module can change without touching its tests. No test recomputes its expected value with the code under test.
- **Seams:** there are two, the highest available.
  - `cli.run(argv, options)` is the in-process seam for almost everything. Its options (`env`, `stdin`, `fetch`, `signal`, `resources`, the clock) are the only adapters a test swaps. Each has a production adapter and a test adapter, so each is a real seam. Zod and the config folder are not seams: tests point `XDG_CONFIG_HOME` through `env`.
  - A spawned process, of the example CLI or a fixture CLI, tests only what only a process shows: a closed pipe, signals, the real exit code, and the order of the streams under `2>&1`.
- **Type-level tests** pin the author's surface: plan/apply versus run, `ctx.fail` codes, `uses` keys, Target fields, `ctx.page` and `ctx.resume`.
- **How slices are built:** test-first (`/tdd`), one behaviour, its test, then the code.
- **Acceptance:** [behaviours.md](behaviours.md) lists every behaviour the v0.1.3 tests pinned, with lines that a decided spec changes rewritten to it. A slice is done when each line in its groups has a test, along with the slice's own items.
- **Prior art:** v0.1.3's tests already cross the same seam (`cli.run` with a fake `fetch`, a spawned CLI for EPIPE). They are deleted in slice 01, and `behaviours.md` keeps the record.
- **Example CLI:** it runs on the kernel from the slice that first supports each of its commands. Its packed-install test proves that the published kernel installs, type-checks and runs as a dependency.

## Out of Scope

- **Sibling packages:** setup and the Skill sync, the conformance testkit, docs-lint, auth and the eval come after the kernel, each as a sibling package.
- **Unmeasured output variants:** log silence off a TTY and NDJSON for List Commands wait for the eval.
- **`doctor`.**
- **The completion map's out list:** everything the [completion map](../completion/map.md) lists as out (`ctx.prompt()`, token-compressed formats, input hardening, MCP, shell completions, OpenAPI-generated commands, Bun/Deno, a single binary, `docs`/`skill show` commands, coloured tables).
- **Publishing:** nothing is published from the branch.

## Further Notes

- **`doctor`:** once setup and auth exist, decide whether a CLI needs one. If so, add a `createCli({ checks })` seam that each of them fills; it is purely additive.
- **After the last slice:** review every decision for a design narrowed to one case where the need is general.
- **Decisions changed here:** this spec overrides two of the [completion map](../completion/map.md)'s decisions, "one package with subpaths" and "Layout". ADR 0015 records why, and ADR 0014 is amended so that the CLI never names its Skills.
