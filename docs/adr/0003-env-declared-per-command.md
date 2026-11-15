# Environment declared per command, secrets kept out of input

Each command declares the environment variables it reads as a Zod object, checked before `run` or `plan` so a missing token is a Usage Error naming the variable rather than an internal failure halfway through. Declaring at the CLI level would make a variable one command requires block every other command, including those that never read it. Input fields named like credentials, such as `password` or `apiKey`, fail `createCli`, because a secret passed as a flag stays in shell history and in the agent's context.

## Considered Options

- Environment at the CLI level, or at both levels merged: rejected, a required variable would gate unrelated commands, and merging adds conflict rules for no current need. A variable shared by several commands is one exported schema imported by each.
- Flagging any field containing `token`: rejected, it catches `pageToken`-style cursors used for Truncation and `maxTokens`-style limits, and `createCli` has no way to waive a false positive.
