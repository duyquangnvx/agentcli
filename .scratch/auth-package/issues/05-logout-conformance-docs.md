# 05: `logout`, conformance, how-to, ADR

Status: ready-for-agent

**What to build:**

1. `logout`, with `plan` returning `{ revoke, clear }` and `apply` revoking (RFC 7009) and then clearing, as in the sign-in spec.
2. The fixture CLI as a spawned binary, and its `checkConformance` test in the `spawned` vitest project, with no `skip`.
3. The how-to "Sign in to an API" in the kernel package's docs, saying no real provider has been tried. A pointer from the README.
4. ADR 0013 amended (package, `ctx.again`) and moved to `accepted`.
5. Sign-in tickets: 01 gets `## Answer` (`ctx.again`), 02 to 05 are marked built by this spec, and 06 stays `ready-for-human`, blocked by this spec's 04. The completion map's row A points at this spec.

See `../spec.md` (Example and eval, Docs and ADR).

**Blocked by:** 04

- [ ] Behaviours: `logout`, conformance and docs
- [ ] `pnpm check` passes
- [ ] An `## Unreleased` line in CHANGELOG
