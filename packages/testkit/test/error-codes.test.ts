import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { checkConformance } from "../src/index.ts";
import { check, SPAWN_TEST_MS, test } from "./fake.ts";

const resourceCli = fileURLToPath(new URL("./fixtures/resource-cli.ts", import.meta.url));

test(
  "an example ending in INTERNAL fails internal-error, naming the argv",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      'argv[0] === "show" ? fail("INTERNAL", 1) : out("{}")',
    );
    expect(failures).toEqual([
      {
        check: "internal-error",
        argv: ["show", "a b"],
        expected: "no framework failure-class code",
        actual: "INTERNAL",
      },
    ]);
    expect(ran).toContain("internal-error");
  },
  SPAWN_TEST_MS,
);

test(
  "a failure whose code is missing from --schema fails undeclared-code, and a code a command or the framework declares passes",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      '({ show: () => fail("NOT_FOUND", 3), make: () => fail("GONE", 3), wipe: () => fail("constructor", 1) })[argv[0]]()',
    );
    expect(failures.filter((f) => f.check === "undeclared-code")).toEqual([
      {
        check: "undeclared-code",
        argv: ["make", "--dry-run"],
        expected: "a code in the command's errors or the framework's codes in --schema",
        actual: "GONE",
      },
      {
        check: "undeclared-code",
        argv: ["wipe", "--dry-run", "x"],
        expected: "a code in the command's errors or the framework's codes in --schema",
        actual: "constructor",
      },
    ]);
    expect(ran).toContain("undeclared-code");
    expect(
      (
        await check(
          at,
          'argv[0] === "show" ? fail("NOT_FOUND", 3) : fail("CONFIRMATION_REQUIRED", 2)',
        )
      ).failures,
    ).toEqual([]);
  },
  2 * SPAWN_TEST_MS,
);

test(
  "a code a used Resource declares counts as declared",
  async () => {
    const { ran, failures } = await checkConformance({
      command: [process.execPath, "--conditions=source", resourceCli],
    });
    expect(failures).toEqual([]);
    expect(ran).toEqual(
      expect.arrayContaining(["error-line", "internal-error", "undeclared-code"]),
    );
  },
  SPAWN_TEST_MS,
);
