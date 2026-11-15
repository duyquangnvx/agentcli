# 01: Examples round-trip through the Command Line

Status: ready-for-agent

**What to build:** `createCli` rejects an example whose rendered Command Line does not parse back to input the schema accepts, so a field no command line can produce (such as `z.date()`) fails at construction instead of on every call.

**Blocked by:** None

- [x] Each example is rendered with the command's Command Line, parsed back, and checked against the input schema; a failure names the example and the first bad field
- [x] An input field of a kind the command line cannot carry, such as `z.date()`, fails `createCli` through its example
