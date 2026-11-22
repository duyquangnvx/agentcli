# @duyquangnvx/agentcli-testkit

Conformance checks for a CLI built on [`@duyquangnvx/agentcli`](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/README.md). `checkConformance` spawns the binary as a real process for each example and judges the calls against [the runtime contract](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/docs/contract.md): exit codes, one JSON value on stdout, the Error Line, no ANSI when piped, usage errors, stdin left open, pipes closed early, `--limit 1`, the `--confirm` guard, Job Commands under `--wait 0`, the Framework Line before the data under `2>&1`, and exit 143 with no Framework Line once a slow call, sent SIGTERM 2 s in, outlives the grace: the process must exit on its own, not die by the signal.

```sh
npm install --save-dev @duyquangnvx/agentcli-testkit
```

The kernel and `zod` are peer dependencies; install the same version as the kernel, which is released with it.

```ts
import { checkConformance } from "@duyquangnvx/agentcli-testkit";

const { ran, failures } = await checkConformance({
  command: [process.execPath, "/abs/path/to/dist/bin.js"],
  skip: ["setup", "update"],
});
```

`failures` is empty for a CLI that keeps the contract, and `ran` lists the checks that judged a call. [Check a CLI from outside](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/docs/how-to/check-conformance.md) covers the options, what each call sees, every check, and why `setup` and `update` go in `skip`; the installed kernel holds the guide for its version at `node_modules/@duyquangnvx/agentcli/docs/how-to/check-conformance.md`.

The package runs on POSIX only, since it relies on process groups and signals, and requires Node 22+ and Zod 4.
