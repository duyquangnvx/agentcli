import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { checkConformance } from "../src/index.ts";
import { check, SCHEMA, SPAWN_TEST_MS, test } from "./fake.ts";

const slowCli = fileURLToPath(new URL("./fixtures/slow-cli.ts", import.meta.url));

test(
  "a CLI on the kernel whose command outlives the grace after SIGTERM exits 143 and passes sigterm-grace",
  async () => {
    const { ran, failures } = await checkConformance({
      command: [process.execPath, "--conditions=source", slowCli],
    });
    expect(failures).toEqual([]);
    expect(ran).toContain("sigterm-grace");
  },
  SPAWN_TEST_MS,
);

const SHOW_ONLY = { ...SCHEMA, commands: SCHEMA.commands.filter((c) => c.command === "show") };

test(
  "a call that prints an Error Line past the grace after SIGTERM fails sigterm-grace",
  async ({ at }) => {
    const { failures } = await check(
      at,
      `const done = setTimeout(() => out("{}"), 5000);
process.on("SIGTERM", () => {
  clearTimeout(done);
  setTimeout(() => fail("NOT_FOUND", 3), 3000);
});`,
      { schema: SHOW_ONLY },
    );
    expect(failures).toEqual([
      {
        check: "sigterm-grace",
        argv: ["show", "a b"],
        expected: "exit code 143 with no Framework Line, once 2000 ms pass after SIGTERM",
        actual: expect.stringMatching(/^exit code 3 after \d+ ms: \{"error":\{"code":"NOT_FOUND"/),
      },
    ]);
  },
  SPAWN_TEST_MS,
);
