# 03: Keep testkit's Contract facts in one module, checked against contract.md

Status: ready-for-agent

**What to build:** Gather the Contract facts testkit's judges use, now in `conformance.ts` (`USAGE_EXIT_CODE`, `CONFIRMATION_REQUIRED`, `FAILURE_CLASS_CODES`, `LINES_BEFORE_DATA`), `sigterm-grace.ts` (`SIGTERM_EXIT_CODE`, `CANCEL_GRACE_MS`, `DISPOSE_GRACE_MS`, `FRAMEWORK_LINE_KEYS`) and `argv-flags.ts` (`VALUED_FLAGS`), into one `packages/testkit/src/contract.ts`, and add a test that reads `packages/agentcli/docs/contract.md` and fails when a fact differs. Rename `framework-line.ts`'s `CommandLine` type to `NamedCall`. See `../spec.md`. Independent of 02.

- [ ] Every Contract constant the testkit uses lives in `contract.ts`
- [ ] A test fails when `contract.md`'s code table or Exit Classes disagree with `contract.ts`
- [ ] `CommandLine` in `framework-line.ts` is `NamedCall`
- [ ] `pnpm check` passes
