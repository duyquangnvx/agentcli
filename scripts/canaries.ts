import { spawnSync } from "node:child_process";
import { type Dirent, readdirSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

const CANARY_DIR = "lint/canary";
const OXLINT = "node_modules/oxlint/bin/oxlint";
const CANARY_FILE = /^(?<plugin>[a-z-]+)\.(?<rule>[a-z-]+)(?:\.test)?\.ts$/u;

const reportSchema = z.object({
  diagnostics: z.array(z.object({ code: z.string().optional(), filename: z.string() })),
});

const toPosix = (path: string): string => path.replaceAll("\\", "/");

function parseReport(stdout: string, stderr: string): z.infer<typeof reportSchema> {
  try {
    return reportSchema.parse(JSON.parse(stdout));
  } catch (error) {
    throw new Error(
      `Expected a JSON report from oxlint, got:
${stdout}${stderr}`,
      { cause: error },
    );
  }
}

const filesUnder = (dir: string): readonly Dirent[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return filesUnder(join(dir, entry.name));
    return entry.isFile() ? [entry] : [];
  });

const canaries = filesUnder(CANARY_DIR).flatMap((entry) => {
  const groups = CANARY_FILE.exec(entry.name)?.groups;
  return groups
    ? [
        {
          file: toPosix(join(entry.parentPath, entry.name)),
          code: `${groups.plugin}(${groups.rule})`,
        },
      ]
    : [];
});

const run = spawnSync(process.execPath, [OXLINT, "--type-aware", "--format=json", CANARY_DIR], {
  encoding: "utf8",
});
const report = parseReport(run.stdout, run.stderr);
const fired = new Set(
  report.diagnostics.map((diagnostic) => `${diagnostic.code} ${toPosix(diagnostic.filename)}`),
);
const silent = canaries.filter((canary) => !fired.has(`${canary.code} ${canary.file}`));

for (const canary of silent) {
  process.stderr.write(
    `${canary.file}: ${canary.code} did not fire. Turn the rule back on, or fix the rule.\n`,
  );
}
process.stdout.write(
  `${canaries.length - silent.length} of ${canaries.length} lint canaries fired.\n`,
);
process.exitCode = canaries.length > 0 && silent.length === 0 ? 0 : 1;
