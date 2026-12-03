import { configDefaults, defineConfig } from "vitest/config";

const SOURCE_CONDITION = "source";
const SPAWNED_SUITE_WORKERS = 2;
const SPAWNED_SUITES = [
  "packages/agentcli/test/testkit/**/*.test.ts",
  "examples/bundle.test.ts",
  "examples/todo/test/conformance.test.ts",
  "examples/github/test/conformance.test.ts",
  "packages/agentcli/test/auth/conformance.test.ts",
  "packages/agentcli/test/auth/loopback-process.test.ts",
  "packages/agentcli/test/setup/real-npm.test.ts",
  "packages/agentcli/test/setup/cancel.test.ts",
  "packages/agentcli/test/process.test.ts",
  "packages/agentcli/test/setup/entry-loads.test.ts",
  "packages/agentcli/test/proxy.test.ts",
  "scripts/require-posix-sh.test.ts",
];
// The eval's runs each start the example CLI from source, so they run after the spawned suites rather than beside them.
const EVAL_RUNS = [
  "packages/eval/test/runs.test.ts",
  "packages/eval/test/probe.test.ts",
  "packages/eval/test/refs.test.ts",
  "packages/eval/test/ref-cleanup.test.ts",
  "packages/eval/test/kill.test.ts",
  "packages/eval/test/worktrees.test.ts",
  "packages/eval/test/suite.test.ts",
];
const PROPERTY_SUITES = ["**/*.property.test.ts"];
const ABOVE_PROPERTY_TIME_LIMIT_MS = 30_000;
const UNIT_GROUP = 0;
const SPAWNED_GROUP = 1;
const EVAL_RUNS_GROUP = 2;
const EVAL_RUNS_ARE_SUPPORTED = process.platform !== "win32";
const EXCLUDED = [...configDefaults.exclude, "externals/**", "lint/canary/**", ".claude/**"];

export default defineConfig({
  ssr: { resolve: { conditions: [SOURCE_CONDITION] } },
  test: {
    exclude: EXCLUDED,
    globalSetup: ["scripts/require-posix-sh.ts", "scripts/run-temp-dir.ts"],
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          exclude: [...EXCLUDED, ...SPAWNED_SUITES, ...EVAL_RUNS, ...PROPERTY_SUITES],
          sequence: { groupOrder: UNIT_GROUP },
        },
      },
      {
        extends: true,
        test: {
          name: "property",
          include: PROPERTY_SUITES,
          setupFiles: ["scripts/property-time-limit.ts"],
          testTimeout: ABOVE_PROPERTY_TIME_LIMIT_MS,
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
      // The eval is POSIX-only: it hard-codes /usr/bin, and Windows' temp folder sits under the home folder that holds .claude/, so a run fails RUN_FOLDER_UNSAFE.
      ...(EVAL_RUNS_ARE_SUPPORTED
        ? [
            {
              extends: true,
              test: {
                name: "eval-runs",
                include: EVAL_RUNS,
                sequence: { groupOrder: EVAL_RUNS_GROUP },
              },
            },
          ]
        : []),
    ],
  },
});
