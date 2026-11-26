import { fstatSync, statSync } from "node:fs";

import { z } from "zod";

import { createCli, defineCommand } from "../../src/index.ts";

const LEFT_FD = 3;

const isDevNull = (fd: number): boolean => {
  try {
    return fstatSync(fd).rdev === statSync("/dev/null").rdev;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EBADF") return false;
    throw error;
  }
};

const cli = createCli({
  name: "fixture",
  version: "1.0.0",
  commands: {
    echo: defineCommand({
      description: "Echo the input.",
      input: z.object({ text: z.string().describe("Text to echo") }),
      examples: [{ input: { text: "hi" } }],
      run: (input) => input.text,
    }),
  },
  onRunEnd: (_run, ctx) => {
    ctx.log(`fd ${LEFT_FD} ${isDevNull(LEFT_FD) ? "is still open" : "is closed"}`);
  },
});

await cli.main();
