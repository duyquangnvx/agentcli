# 03: The V2 pretty branch

Status: resolved

**What to build:** branch `variant/v2-pretty` where a List Command's data on stdout is `JSON.stringify(data, null, 2)`. Other commands stay one line. See `../spec.md` (Variants to measure). The branch is local, from `dev`, never pushed or merged; commit on it, not on `dev`.

- [x] `pnpm example list` piped prints the array indented by 2 spaces; `next` is unchanged on stderr
- [x] The eval accepts the ref (dry run plans it, no `REF_UNSUPPORTED`)

**Blocked by:** —

Built on the local branch at 1643ec1; the dry runs plan 30 (V1) and 45 (V2) runs.
