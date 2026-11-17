# 05: `internal-error` and `undeclared-code`

Status: ready-for-agent

**What to build:** Two checks on a failure's `code`: `internal-error` fails any example ending in a framework failure-class code (`INTERNAL`, `OUTPUT_INVALID`, `UNSAFE_METHOD_IN_PLAN`), and `undeclared-code` fails a code missing from the command's `errors` and the framework's codes in `--schema`. See `../spec.md`.

**Blocked by:** 01

- [ ] A fake binary whose example ends in `INTERNAL` fails `internal-error` naming the argv
- [ ] A fake binary failing with a code missing from `--schema` fails `undeclared-code`
- [ ] The example CLI still returns no failures, and `ran` lists both checks
