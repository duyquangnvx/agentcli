# Architecture of the finished agentcli

Status: superseded by [the kernel spec](../kernel/spec.md)

Where each sprint of [the completion map](map.md) lands in the code, and the one restructuring that keeps them from scattering. Vocabulary is the `codebase-design` skill's (module, interface, seam, adapter, depth); domain terms are in [GLOSSARY.md](../../GLOSSARY.md). Supersedes the roadmap's architecture spec, whose items have shipped.

## The pressure

Today a command's kind is read off its definition wherever it matters: `command.list` and `effectOf` are branched on in `command.ts` (`inputOf`), `command-line.ts`, `invoke.ts`, `help.ts` and `validate.ts`. The sprints add four more such facts, each with framework-added input, context fields, `--schema` marks, help lines and authoring rules:

| Fact | Adds to input | Adds to Context | `--schema` | Sprint |
| --- | --- | --- | --- | --- |
| List Command | `limit`, `cursor` | `page` | `list: { limit }` | shipped |
| Target on `destructive` | `confirm` | — | `target` | 5 |
| `uses` | — | one field per Resource; joined `env`, `errors` | env and errors joined | 6 |
| Job Command | `wait` | `resume` (write job) | `job: { resume }` | 7 |
| always | — | `cli`, `signal`, `fail` | `docs`, `skills` | 2b, 1b, 6 |

Read off the definition in each module, every row touches six modules, and `src/testkit/docs.ts` must repeat the same reading to parse documented calls.

## Two shapes

**A. Grow in place.** Keep `CommandDef` as the only description of a command; each module checks `command.job`, `command.target`, `command.uses` as it checks `command.list` now. No new module. Each sprint edits six modules, a missed one is a silent drift (help without `--wait`, the parser without `--confirm`), and a write job's joined environment must be computed in `invoke`, `help` and `validate` alike.

**B. Compile once.** `createCli` turns each `Command` into a `Compiled` command, the one place that knows what the framework adds to it. Every other module reads `Compiled` and never branches on a definition field.

```ts
type Shape =
  | { kind: "plain" }
  | { kind: "list"; limit: number }
  | { kind: "job"; done: (status: unknown) => boolean }        // read job
  | { kind: "writeJob"; resume: Compiled };                       // write or destructive

interface Compiled {
  readonly command: AnyCommand;
  readonly effect: Effect;
  readonly shape: Shape;
  readonly target?: string;
  readonly input: z.ZodObject;                    // own fields + limit/cursor, confirm, wait
  readonly added: readonly AddedField[];          // which of those the framework owns, for help, parser and validate
  readonly env: z.ZodObject;                      // own + every used Resource's, transitively (+ resume's)
  readonly errors: Readonly<Record<string, ErrorCodeDef>>;  // own + Resources' (+ resume's) + framework
  readonly resources: readonly AnyResource[];     // creation order, deduplicated by definition
}

function compile(command: AnyCommand, tree: CommandTree): { compiled?: Compiled; issues: string[] };
```

**Pick B.** Each fact has one owner: `compile.ts` decides what a List, Job, Target or `uses` adds, and its issues are the authoring rules (`validate.ts` keeps only rules about the tree and examples). Callers learn one type instead of four optional fields and their combinations. The deletion test holds: remove `compile.ts` and its joins reappear in `invoke`, `help`, `command-line`, `validate` and `testkit/docs`. `inputOf` and `envFields` fold into it.

`compile` is pure and cached per command; it needs the tree only to check that a `resume` is a read job in it.

## Layout

One package. Core flat in `src/`; a folder exists only where an import boundary does (map: Layout).

No `src/core/`: it would add no rule the flat layout lacks ("`src/*.ts` imports nothing in `src/*/`" is one Biome rule), and "core" names a layer, not a feature. Split when a second transport for the same Command is real, such as MCP: a transport-free core (`command`, `compile`, `invoke`, `scope`, `job`) and `cli/` (argv, help, output, `--schema`).

```
src/
  index.ts          public entry: createCli, defineCommand, defineResource, CliError, types
  command.ts        CommandDef, Context types, defineCommand            (author's surface)
  resource.ts       defineResource, replace                             (6)
  compile.ts        Compiled, Shape, compile: added fields, joins, authoring issues   (new)
  validate.ts       tree- and example-level rules, round-trip           (shrinks)
  command-line.ts   resolve, parse, render: Compiled → words, never --confirm
  input.ts          flags + --input merged, one INVALID_INPUT with every issue
  env.ts            joined env from process and env file
  invoke.ts         one call: gates → input → confirm → env → scope → runner → conform
  scope.ts          Resources created in order, signal, dispose in reverse under grace   (6)
  job.ts            poll(check, done, deadline, signal, clock)          (7)
  errors.ts         CliError(code), FRAMEWORK_ERRORS, classify(error, compiled.errors)
  output.ts         Outcome → Framework Line, data, exit code; OUTPUT_CONTRACT
  help.ts           help text and --schema, both from Compiled
  fetch.ts files.ts fields.ts schema.ts
  home.ts           config folder (env file, skills.json, auth/)       (internal)
  cli.ts            createCli, run, main: signals, EPIPE-safe writes
  setup/            agentcli/setup: setup, update, Skill sync and record    (2b)
  testkit/          agentcli/testkit: conformance.ts (black box), docs.ts (parser)  (1, 2)
  auth/             agentcli/auth: oauth, store, lock, device flow    (8)
eval/               harness, tasks, fixtures; not shipped                (3)
example/            todo CLI with package.json, Skill, docs              (2b)
docs/contract.md    shipped runtime contract                             (9)
```

Import boundaries, enforced by Biome: `setup/`, `auth/` and `testkit/conformance.ts` import only `index.ts`, `zod` and `node:*` (`auth/` and `setup/` also `home.ts`); only `testkit/docs.ts` may import `command-line.ts` and `compile.ts`; nothing in core imports a subpath.

## One call

```
main()              cli.ts      SIGINT/SIGTERM → AbortSignal; writes that hit EPIPE are dropped
 run(argv, opts)    cli.ts      resolve path, parse, reply to --help/--schema/--version
  invoke            invoke.ts
   1 gates                      --dry-run on read; --confirm missing on destructive     (before input)
   2 input          input.ts    flags + --input against compiled.input
   3 confirm                    --confirm deep-equal to the Target, CONFIRMATION_MISMATCH
   4 env            env.ts      compiled.env; env file read when it is non-empty
   5 open scope     scope.ts    create compiled.resources (replaced ones skipped), signal-aware
   6 runner by compiled.shape
       plain | list     run (list: ctx.page)
       job              job.poll(run, done) under --wait
       write            plan (read-only fetch) → dry run? Outcome.dryRun with render(input)+--confirm
                        : apply
       writeJob         apply → ctx.resume(statusInput) → job.poll(resume's run)
   7 conform        output schema, list limit, next = render(…)
   8 close scope    scope.ts    dispose in reverse, DISPOSE_GRACE_MS each
  classify          errors.ts   CliError code → Exit Class from compiled.errors; undeclared → INTERNAL
  toOutput          output.ts   stderr logs (already written) → Framework Line → stdout data → exit code
 cancellation       cli.ts      outcome within ABORT_GRACE_MS, else 130/143 with no Framework Line
```

`Outcome` becomes a tagged union the output module alone prints: `done { data, next? } | dryRun { changes, command } | failed { error } | cancelled { signal }`.

## Seams

Real seams, each with two adapters, all passed through `RunOptions`, which tests cross through `cli.run`:

| Seam | Production | Test | Since |
| --- | --- | --- | --- |
| `Io` | process streams, EPIPE dropped | buffers | shipped |
| `fetch` | global `fetch` | fake server | shipped |
| `stdin`, `env`, env file | process | values | shipped |
| `signal` | from `main()`'s handlers | caller's `AbortController` | 6 |
| Resource | its `create` | `replace(def, fake)` | 6 |
| clock (sleep, now) | timers | fake clock, so a 600 s wait runs in a test instantly | 7 |

`job.ts` takes the clock as a parameter; it is the only new seam the plan needs. Not seams: Zod (one adapter, map: Decisions), the config folder (`home.ts` is internal; tests set `XDG_CONFIG_HOME` through `env`).

## Sprint by module

| Sprint | Modules |
| --- | --- |
| cleanup before 1 | dissolve `util.ts`; break `invoke.ts`/`output.ts` type cycle by moving `Next` and `Outcome` into `output.ts`'s input types |
| 1 testkit | `testkit/conformance.ts`; `cli.ts` (EPIPE); `help.ts` (`list`, example `argv` in `--schema`); `command-line.ts` (no `--yes` in render) |
| 2b skills | `setup/`, `home.ts`, `cli.ts` (`packageDir`, `ctx.cli`), `help.ts` (docs, skills) |
| 2 docs-lint | `testkit/docs.ts` |
| 1b calling conventions | `errors.ts` (`classify`, `UsageError` gone), `command.ts` (`ctx.fail`), `help.ts`, `input.ts` hints |
| **with 1b** | **`compile.ts`, absorbing `inputOf`, `envFields`, list rules; before 5 adds the first new row** |
| 4 output under pipes | `output.ts`, `cli.ts` (order of writes) |
| 5 target | `compile.ts` (`confirm`, rules), `invoke.ts` (gates 1 and 3), `command-line.ts` (dry-run render) |
| 6 resources | `resource.ts`, `scope.ts`, `compile.ts` (joins), `cli.ts` (signals) |
| 7 long jobs | `job.ts`, `compile.ts` (`wait`, `writeJob`), `invoke.ts` (runners) |
| 8 sign-in | `auth/` only |
| 9 v1 | `docs/contract.md`, `test:pack` |

## Decided

- A write job's `env`, `errors` and `resources` join its `resume`'s, so one scope serves both and a missing variable fails before `apply` starts the job ([long-jobs](../long-jobs/spec.md)).
- `compile.ts` lands as the last ticket of Sprint 1b ([calling-conventions issue 03](../calling-conventions/issues/03-compile-once.md)), a refactor with no behaviour change, so Sprints 5–7 each add one `Shape` or field instead of six edits. `describe` reads `Compiled`, so `--schema` and help agree by construction.
