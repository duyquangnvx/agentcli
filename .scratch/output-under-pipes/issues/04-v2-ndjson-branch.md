# 04: The V2 NDJSON branch

Status: ready-for-agent

**What to build:** branch `variant/v2-ndjson` where a List Command prints one JSON item per line on stdout and nothing for an empty page. `next` and its cursor stay on stderr. Other commands stay one line. The example Skill's and root `--help`'s sentence on stdout says a List Command prints one JSON item per line. See `../spec.md` (Variants to measure). The branch is local, from `dev`, never pushed or merged; commit on it, not on `dev`.

- [ ] `pnpm example list` piped prints one item per line; an empty list prints nothing on stdout
- [ ] The Skill and `--help` sentences match
- [ ] The eval accepts the ref (dry run plans it, no `REF_UNSUPPORTED`)

**Blocked by:** —
