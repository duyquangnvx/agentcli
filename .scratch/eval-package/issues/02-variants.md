# 02: Variants as git refs

Status: ready-for-agent

**What to build:**

- `--ref`, given once or more, builds each ref in a temporary worktree with `pnpm install --frozen-lockfile` and a `todo` shim to its example.
- A ref from before the rewrite is refused before any run.
- Worktrees are removed however the batch ends.
- The report shows refs side by side, with the "B beats A" verdict.
- The ref tests live in the `spawned` vitest project.

See `../spec.md` (Variants, Scoring and reports).

**Blocked by:** 01

- [ ] Behaviours: Variants
- [ ] `pnpm check` passes
