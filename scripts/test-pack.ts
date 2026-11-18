import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";

const repo = resolve(import.meta.dirname, "..");
const tsc = join(repo, "node_modules/.bin/tsc");
const PACKAGES_DIR = "packages";

const Manifest = z.object({
  name: z.string(),
  private: z.boolean().optional(),
  files: z.array(z.string()),
  peerDependencies: z.record(z.string(), z.string()).optional(),
});
type Manifest = z.infer<typeof Manifest>;

interface Publishable {
  readonly dir: string;
  readonly manifest: Manifest;
}

const readManifest = (dir: string): Manifest => {
  const path = join(dir, "package.json");
  const parsed = Manifest.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success) throw new Error(`${path}: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
};

const publishables = (): Publishable[] =>
  readdirSync(join(repo, PACKAGES_DIR))
    .map((name) => join(repo, PACKAGES_DIR, name))
    .map((dir) => ({ dir, manifest: readManifest(dir) }))
    .filter(({ manifest }) => manifest.private !== true);

const consumerOf = (name: string): string => `import * as entry from "${name}";

export type Entry = typeof entry;
`;

const TSCONFIG = {
  compilerOptions: {
    strict: true,
    module: "nodenext",
    moduleResolution: "nodenext",
    target: "es2023",
    types: ["node"],
    noEmit: true,
    allowImportingTsExtensions: true,
  },
  include: ["consumer.ts"],
};

const run = (command: string, args: string[], cwd: string): void => {
  execFileSync(command, args, { cwd, stdio: ["ignore", "ignore", "inherit"] });
};

const ENTRY_FIELDS = ["main", "types", "exports", "bin"];

const Entries = z.json();
type Entries = z.infer<typeof Entries>;

const pathsIn = (value: Entries): string[] => {
  if (typeof value === "string") return value.includes("*") ? [] : [value];
  if (Array.isArray(value)) return value.flatMap(pathsIn);
  if (value === null || typeof value !== "object") return [];
  return Object.values(value).flatMap(pathsIn);
};

const assertShipped = (installed: string, manifest: Manifest): void => {
  const packed = z
    .record(z.string(), Entries)
    .parse(JSON.parse(readFileSync(join(installed, "package.json"), "utf8")));
  const named = ENTRY_FIELDS.flatMap((field) => pathsIn(packed[field] ?? null));
  const missing = [...manifest.files, ...named].filter(
    (path) => !existsSync(join(installed, path)),
  );
  if (missing.length > 0) {
    throw new Error(
      `The installed ${manifest.name} lacks ${missing.join(", ")}, which its package.json names.`,
    );
  }
};

const testPack = ({ dir, manifest }: Publishable): void => {
  const work = mkdtempSync(join(tmpdir(), "agentcli-pack-"));
  const dist = join(dir, "dist");
  try {
    rmSync(dist, { recursive: true, force: true });
    run("pnpm", ["pack", "--pack-destination", work], dir);
    const tarball = readdirSync(work).find((name) => name.endsWith(".tgz"));
    if (!tarball) throw new Error(`pnpm pack wrote no .tgz into ${work}`);

    writeFileSync(join(work, "package.json"), JSON.stringify({ type: "module", private: true }));
    writeFileSync(join(work, "consumer.ts"), consumerOf(manifest.name));
    writeFileSync(join(work, "tsconfig.json"), JSON.stringify(TSCONFIG));
    const peers = Object.entries(manifest.peerDependencies ?? {}).map(
      ([peer, range]) => `${peer}@${range}`,
    );
    run("pnpm", ["add", "--prefer-offline", `./${tarball}`, ...peers, "@types/node@^22"], work);

    assertShipped(join(work, "node_modules", manifest.name), manifest);
    execFileSync(tsc, ["-p", "."], { cwd: work, stdio: "inherit" });
    run(process.execPath, ["consumer.ts"], work);
    console.log(`The packed ${manifest.name} installs, type-checks and runs.`);
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(dist, { recursive: true, force: true });
  }
};

for (const publishable of publishables()) testPack(publishable);
