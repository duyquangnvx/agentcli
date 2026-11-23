# 04: The V2 NDJSON branch

Status: resolved

**What to build:** branch `variant/v2-ndjson` where a List Command prints one JSON item per line on stdout and nothing for an empty page. `next` and its cursor stay on stderr. Other commands stay one line. The example Skill's and root `--help`'s sentence on stdout says a List Command prints one JSON item per line. See `../spec.md` (Variants to measure). The branch is local, from `dev`, never pushed or merged; commit on it, not on `dev`.

- [x] `pnpm example list` piped prints one item per line; an empty list prints nothing on stdout
- [x] The Skill and `--help` sentences match
- [x] The eval accepts the ref (dry run plans it, no `REF_UNSUPPORTED`)

**Blocked by:** —

Built on the local branch at 118499a; the dry runs plan 30 (V1) and 45 (V2) runs.
