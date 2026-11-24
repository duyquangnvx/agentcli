---
status: accepted
---

# Stay on TypeScript 5 until defineCommand's errors hold on TypeScript 7

The repo stays on TypeScript 5 (`typescript` `^5.6.0`), though 7.0.2 is `latest` and the build, `test:pack`, lint and tests all pass on it. On a call that matches none of `defineCommand`'s overloads, TypeScript 5 reports the error against the closest overload, so a List Command given a `target` gets one error on `target`. TypeScript 7 reports it against the last overload, `ReadDef`, so the same call also gets errors on its valid `list`, `output` and `effect`, and an Author, often an agent, fixes lines that were right. The 30 `@ts-expect-error` type tests in `destructive-command`, `job-command`, `list-command` and `write-command` move with it.

Revisit when `defineCommand` gives the same precise error on TypeScript 7, either through one signature that tells the kinds apart before inference or through one function per kind of command, or when TypeScript 7 again reports against the closest overload.

## Considered Options

- Move each `@ts-expect-error` to the line TypeScript 7 reports: rejected, since the tests would pin arbitrary lines and Authors would still get the misleading errors.
