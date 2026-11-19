# Testkit package behaviours

This is the acceptance list for the [testkit package spec](spec.md). It holds three kinds of lines:

- every behaviour that v0.1.3's testkit tests pinned (`34bc5a1:test/testkit.test.ts`);
- the checks that kernel tickets deferred;
- this spec's changes, each linked to the spec.

A slice is done when every line in its groups has a test.

"Fake" means a binary written by the test that prints an agentcli-shaped `--schema` and logs each call.

## Running (01)

- The example CLI passes every check, and `ran` lists each check it can exercise (testkit.test.ts)
- A conforming fake has no failures (testkit.test.ts)
- Write examples run only with `--dry-run`; destructive ones run with `--dry-run`, and once more with no flag added (testkit.test.ts)
- A call sees only `PATH`, `HOME`, `XDG_CONFIG_HOME` and the caller's `env` (testkit.test.ts)
- An env file under the caller's config folder never reaches a call (testkit.test.ts)
- With no `cwd`, every call runs in the temporary folder (testkit.test.ts)
- Each example is spawned once for the output checks and judged by each of them (testkit.test.ts)
- A call that never exits is killed and fails `deadline` (testkit.test.ts)
- A grandchild that ignores SIGTERM is killed after the grace, even when the child has exited (testkit.test.ts)
- A command in `skip` gets no call in any check ([spec](spec.md), Interface)
- A `skip` path missing from `--schema` rejects before any call, naming it ([spec](spec.md), Interface)
- On a platform other than POSIX, `checkConformance` rejects before any call ([spec](spec.md), Interface)
- The kernel and testkit tarballs install side by side and run `checkConformance` (spec, Testing)

## Output checks (01)

- A `--help` that exits 1 or prints nothing fails `help` (testkit.test.ts)
- Two JSON values or a log line on stdout fail `stdout-json`, naming the argv (testkit.test.ts)
- A failure with text on stdout fails `error-line` (testkit.test.ts)
- A failure whose last stderr line is not an Error Line fails `error-line` (testkit.test.ts)
- A failure whose exit code is not its code's Exit Class fails `error-line` (testkit.test.ts)
- An ANSI escape on stdout or stderr fails `no-ansi` (testkit.test.ts)
- A fake whose `--schema` is not agentcli-shaped gets only `help` and `usage-exit` (testkit.test.ts)
- A fake that is not agentcli-shaped and hangs on `--help` fails `help` (testkit.test.ts)

## Optional examples (01)

- `createCli` accepts a command without `examples`, and a type-level test accepts the definition ([spec](spec.md), Kernel change)
- Help and `--schema` of a command without examples have no Examples section and no `examples` key ([spec](spec.md), Kernel change)
- An example that is given is still checked against the input schema and its rendered Command Line (kernel behaviours, createCli issues)
- A command without examples gets one bare call, `--dry-run` for a write, judged by every output check ([spec](spec.md), Calls for a command without examples)
- A bare call that fails for missing required input passes, since that failure follows the contract ([spec](spec.md))

## Usage and stdin (02)

- An unknown command or unknown flag that exits 1 fails `usage-exit` (testkit.test.ts)
- A call that never exits fails `stdin-closed` for its stdin call (testkit.test.ts)
- A fake that reads stdin to the end fails `stdin-closed` alone, and its process group is killed (testkit.test.ts)
- A read example that crashes on a closed stdout fails `pipe-closed` (testkit.test.ts)
- `pipe-closed` also closes stderr and expects the same exit code (testkit spec)

## Error codes (03)

- An example ending in `INTERNAL` fails `internal-error`, naming the argv (testkit.test.ts)
- A failure whose code is missing from `--schema` fails `undeclared-code` (testkit.test.ts)
- A code a used Resource declares counts as declared (resources spec)

## List and destructive (04)

- A List Command's first example runs once more with `--limit 1` (testkit.test.ts)
- A List Command that ignores `--limit` fails `list-limit` (testkit.test.ts)
- A `next.command` naming no known command fails `list-limit` (testkit.test.ts)
- A Next Line whose `next` has no string `command` fails `list-limit` (testkit.test.ts)
- A List Command whose `--limit 1` call breaks the failure contract fails `list-limit` (testkit.test.ts)
- A write or destructive command never gets `--limit`, even when its `--schema` marks it a list (testkit.test.ts)
- A destructive command that runs without confirmation fails `destructive-guard` (testkit.test.ts)
- `destructive-guard` runs the example in the temporary folder without the caller's env (testkit.test.ts)
- A destructive example that carries `--confirm` fails `destructive-guard` (target spec, Testkit)
- A dry run whose `dryRun.command` lacks `--confirm`, or names another command, fails `destructive-guard`, and that call is never run (target spec, Testkit; kernel ticket 07)

## Jobs and Framework Line (05)

- Every Job Command call gets `--wait 0`; write jobs run only with `--dry-run` (long-jobs spec; kernel ticket 10) (jobs-framework-line.test.ts)
- A job call past `JOB_WAIT_DEADLINE_MS` fails `job-wait` (long-jobs spec) (jobs-framework-line.test.ts)
- A job's `next` naming no read job in `--schema` fails `job-wait` (long-jobs spec) (jobs-framework-line.test.ts)
- A fake that writes the Framework Line after the data under `2>&1` fails `framework-line-first` (output-under-pipes 01; kernel ticket 09) (jobs-framework-line.test.ts)
- The example CLI, with `setup` and `update` in `skip`, passes every check (kernel ticket 09, resources 03) (examples/todo/test/conformance.test.ts)
