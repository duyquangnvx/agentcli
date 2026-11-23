# 08: Build the shared Context once

Status: ready-for-agent

**Blocked by:** 01

**What to build:** Build the Context fields a command and its Resources share once, gate `plan`'s fetch in one place, and check `RESERVED_KEYS` against the Context type, as decided in `../spec.md` under "The shared Context is built once". Low priority. `fetch.test.ts`, `resources.test.ts` and `write-command.test.ts` guard the behaviour.

- [ ] `ScopeOptions` takes `shared` instead of the six fields; `scope.context(uses)` gives the command's Context
- [ ] `invoke.ts` has no `readOnly(ctx.fetch)`; a POST from `plan`'s `ctx.fetch` and from a Resource's fetch while `plan` runs both still fail as a bug
- [ ] A type-level test fails when a Context field is missing from `RESERVED_KEYS` or `RESERVED_KEYS` names a key no Context has
- [ ] `pnpm check` passes
