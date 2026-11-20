import { configDefaults, defineConfig } from "vitest/config";

const SOURCE_CONDITION = "source";
const SPAWNED_SUITE_WORKERS = 2;
const SPAWNED_SUITES = [
  "packages/testkit/test/**/*.test.ts",
  "examples/todo/test/conformance.test.ts",
  "packages/auth/test/conformance.test.ts",
  "packages/setup/test/real-npm.test.ts",
  "packages/setup/test/cancel.test.ts",
  "packages/agentcli/test/process.test.ts",
];
const UNIT_GROUP = 0;
const SPAWNED_GROUP = 1;
const EXCLUDED = [...configDefaults.exclude, "externals/**"];

export default defineConfig({
  ssr: { resolve: { conditions: [SOURCE_CONDITION] } },
  test: {
    exclude: EXCLUDED,
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          exclude: [...EXCLUDED, ...SPAWNED_SUITES],
          sequence: { groupOrder: UNIT_GROUP },
        },
      },
      {
        extends: true,
        test: {
          name: "spawned",
          include: SPAWNED_SUITES,
          maxWorkers: SPAWNED_SUITE_WORKERS,
          sequence: { groupOrder: SPAWNED_GROUP },
        },
      },
    ],
  },
});
