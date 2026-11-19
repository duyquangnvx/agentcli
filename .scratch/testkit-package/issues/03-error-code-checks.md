# 03: Error code checks

Status: ready-for-agent

Blocked by: 02

**What to build:** Add two checks:

- `internal-error`: no example ends in `INTERNAL`, `OUTPUT_INVALID` or `UNSAFE_METHOD_IN_PLAN`.
- `undeclared-code`: a failure's code is in the command's `errors` as `--schema` lists them, Resource codes included, or among the framework's codes.

See the testkit spec (Checks) and the resources spec.

- [ ] Behaviours: Error codes
- [ ] An `## Unreleased` line in CHANGELOG
