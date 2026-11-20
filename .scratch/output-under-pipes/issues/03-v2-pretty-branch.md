# 03: The V2 pretty branch

Status: ready-for-agent

**What to build:** branch `variant/v2-pretty` where a List Command's data on stdout is `JSON.stringify(data, null, 2)`. Other commands stay one line. See `../spec.md` (Variants to measure). The branch is local, from `dev`, never pushed or merged; commit on it, not on `dev`.

- [ ] `pnpm example list` piped prints the array indented by 2 spaces; `next` is unchanged on stderr
- [ ] The eval accepts the ref (dry run plans it, no `REF_UNSUPPORTED`)

**Blocked by:** —
