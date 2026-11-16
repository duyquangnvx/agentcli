# 01: Extract the Command Line module

Status: resolved

**What to build:** A prefactor with no behaviour change. Parsing argv, walking the Command Tree, the global flag table, the usage line and mapping schema issues to flag names move behind one Command Line module built once per Command (cached). Lint, help and input validation read fields from it instead of re-deriving them or being passed `fields`/`positionals` around. See `../spec.md` for the design.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] One module owns argv parsing (globals and values), Command Tree resolution, the global flag table, usage and issue-to-flag mapping
- [ ] Callers no longer pass field lists or positionals into parsing
- [ ] Lint keeps its positional rules, reading fields from the module
- [ ] Every existing test passes unchanged
