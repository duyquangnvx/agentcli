# 05: Run the variants

Status: ready-for-human

**What to build:** nothing new; run the two batches for real, commit both reports, and record the verdict in `../spec.md` by its win rule.

Both spend the Maintainer's subscription quota; the Maintainer gives the go-ahead.

```sh
CLAUDE_CODE_OAUTH_TOKEN=placeholder pnpm eval run --dry-run --ref dev --ref variant/v1-silent-logs --task 2 --task 4 --task 5 --mode with-skill   # runs: 30
CLAUDE_CODE_OAUTH_TOKEN=placeholder pnpm eval run --dry-run --ref dev --ref variant/v2-pretty --ref variant/v2-ndjson --task 1 --task 4 --task 7 --mode with-skill   # runs: 45
```

Then each again with the real token and `--runs` from its dry run.

- [ ] V1 report committed and its verdict in the spec
- [ ] V2 report committed and its verdict in the spec
- [ ] The variant branches deleted; a winner gets its own spec slice and, if it changes ADR 0006 or 0007, an ADR

**Blocked by:** 02, 03, 04, and the Maintainer's go-ahead
