import { spawnSync } from "node:child_process";

const CHECKS = [
  "format:check",
  "typecheck",
  "lint",
  "canaries",
  "knip",
  "test",
  "publint",
  "test:pack",
] as const;

const results = CHECKS.map((name) => {
  process.stdout.write(`\n> ${name}\n`);
  const run = spawnSync(`pnpm run --silent ${name}`, { stdio: "inherit", shell: true });
  return { name, passed: run.status === 0 };
});

const failed = results.filter((result) => !result.passed).map((result) => result.name);
process.stdout.write(
  failed.length === 0 ? "\nRESULT: PASS\n" : `\nRESULT: FAIL (${failed.join(", ")})\n`,
);
process.exitCode = failed.length === 0 ? 0 : 1;
