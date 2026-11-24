import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { z } from "zod";

const BASELINE = "lint-baseline.json";
const OXLINT = "node_modules/oxlint/bin/oxlint";
const IGNORED = "lint/canary/**";

const reportSchema = z.object({
  diagnostics: z.array(
    z.object({
      code: z.string().optional(),
      message: z.string(),
      filename: z.string(),
      labels: z.array(z.object({ span: z.object({ line: z.number(), column: z.number() }) })),
    }),
  ),
});
const baselineSchema = z.record(z.string(), z.number().int().positive());
type Diagnostic = z.infer<typeof reportSchema>["diagnostics"][number];

const toPosix = (path: string): string => path.replaceAll("\\", "/");
const keyOf = (diagnostic: Diagnostic): string =>
  `${toPosix(diagnostic.filename)} ${diagnostic.code ?? diagnostic.message}`;

function parseJson<T>(schema: z.ZodType<T>, text: string, source: string): T {
  try {
    return schema.parse(JSON.parse(text));
  } catch (error) {
    throw new Error(`Expected ${source} to be valid JSON of the expected shape, got:\n${text}`, {
      cause: error,
    });
  }
}

const args = process.argv.slice(2);
const writing = args.includes("--write");
const fixing = args.includes("--fix");
const files = args.filter((arg) => !arg.startsWith("--")).map(toPosix);

const run = spawnSync(
  process.execPath,
  [
    OXLINT,
    "--type-aware",
    "--format=json",
    `--ignore-pattern=${IGNORED}`,
    ...(fixing ? ["--fix"] : []),
    ...files,
  ],
  { encoding: "utf8" },
);
const { diagnostics } = parseJson(reportSchema, run.stdout, "oxlint's report");
const counts: Record<string, number> = {};
for (const diagnostic of diagnostics) {
  const key = keyOf(diagnostic);
  counts[key] = (counts[key] ?? 0) + 1;
}

if (writing) {
  const sorted = Object.fromEntries(
    Object.entries(counts).toSorted(([a], [b]) => a.localeCompare(b)),
  );
  writeFileSync(BASELINE, `${JSON.stringify(sorted, null, 2)}\n`);
  process.stdout.write(
    `${BASELINE}: ${diagnostics.length} violations in ${Object.keys(sorted).length} file and rule pairs.\n`,
  );
} else {
  const baseline = existsSync(BASELINE)
    ? parseJson(baselineSchema, readFileSync(BASELINE, "utf8"), BASELINE)
    : {};
  const inScope = (key: string): boolean =>
    files.length === 0 || files.some((file) => key.startsWith(`${file} `));
  const grown = new Set(
    Object.keys(counts).filter((key) => (counts[key] ?? 0) > (baseline[key] ?? 0)),
  );
  const shrunk = Object.keys(baseline).filter(
    (key) => inScope(key) && (counts[key] ?? 0) < (baseline[key] ?? 0),
  );

  for (const diagnostic of diagnostics.filter((entry) => grown.has(keyOf(entry)))) {
    const span = diagnostic.labels[0]?.span;
    process.stderr.write(
      `${toPosix(diagnostic.filename)}:${span?.line ?? 0}:${span?.column ?? 0}: ${diagnostic.code ?? "oxlint"} ${diagnostic.message}\n`,
    );
  }
  if (grown.size > 0) {
    process.stderr.write(
      `New violations in ${grown.size} file and rule pairs, over ${BASELINE}. Fix them; the baseline only shrinks.\n`,
    );
  }
  if (shrunk.length > 0) {
    process.stderr.write(
      `Fewer violations than ${BASELINE} in ${shrunk.length} pairs. Run \`pnpm lint:baseline\` to lock them in.\n`,
    );
  }
  process.exitCode = grown.size === 0 && shrunk.length === 0 ? 0 : 1;
}
