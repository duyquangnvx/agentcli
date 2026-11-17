# 03: The eval runs another CLI's own tasks

Status: ready-for-agent

**What to build:** `pnpm eval` takes a CLI's task file and scorer instead of the example's, so a gate CLI brings its own tasks. A task passes the gate when it completes in at least 4 of 5 runs. See `../spec.md` "Gate" and [eval](../../eval/spec.md).

**Blocked by:** eval's last ticket

- [ ] A second fixture CLI with two tasks runs through the eval and the report gives its completion per task
- [ ] The prompt names that CLI, not `todo`
