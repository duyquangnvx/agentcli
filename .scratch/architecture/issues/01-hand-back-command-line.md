# 01: Hand back every Command Line through one module

Status: resolved

**What to build:** `command-line.ts` owns the round trip and hands back a Command Line through `handBack(command, input, purpose, carried)`, as decided in `../spec.md` under "Hand back a Command Line from one module". The six call sites in `invoke.ts` and `cli.ts` use it, examples use `exampleCall`, and the renderers become private. Test-first, through `cli.run()`.

- [x] A failed round trip of an input the author's code made (`next`, write job `resume`, `ctx.fail({ run })`) fails as `OUTPUT_INVALID` with `BUG_HINT`; `ctx.fail({ run })` no longer ends as `INTERNAL`
- [x] A dry run or read job whose input has no Command Line fails as `INVALID_INPUT` before `plan` or the first check; a read job no longer waits first
- [x] `ctx.again` whose input has no Command Line keeps its data, has no `next` and logs why
- [x] `commandLineIssue`, `roundTrip` and `shellIssue` live in `command-line.ts`; `validate.ts` imports only what checks examples
- [x] `command-line.ts` exports `parse`, `usage`, `handBack`, `exampleCall` and the round-trip check, and no renderer
- [x] `invoke` takes no `commandLine` callback; the Runtime carries `compiledOf`
- [x] One `### Changed` line under `## Unreleased` in `CHANGELOG.md` for the three caller-visible changes above
- [x] `pnpm check` passes
