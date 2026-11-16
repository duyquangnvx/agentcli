import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "..");
const tsc = join(repo, "node_modules/.bin/tsc");
const work = mkdtempSync(join(tmpdir(), "agentcli-pack-"));

const CONSUMER = `import { createCli, defineCommand } from "agentcli";
import { z } from "zod";

const greet = defineCommand({
  description: "Greet someone.",
  input: z.object({ name: z.string().describe("Who to greet") }),
  output: z.object({ greeting: z.string() }),
  positionals: ["name"],
  examples: [{ input: { name: "Ada" } }],
  run: ({ name }) => ({ greeting: \`Hello, \${name}\` }),
});

const cli = createCli({ name: "hello", version: "1.0.0", commands: { greet } });
const result = await cli.run(["greet", "Ada"]);
const expected = '{"ok":true,"data":{"greeting":"Hello, Ada"}}';
if (result.stdout.trim() !== expected) {
  throw new Error(\`The packed package printed \${result.stdout}, expected \${expected}\`);
}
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

try {
  rmSync(join(repo, "dist"), { recursive: true, force: true });
  run("pnpm", ["build"], repo);
  run("pnpm", ["pack", "--pack-destination", work], repo);
  const tarball = readdirSync(work).find((name) => name.endsWith(".tgz"));
  if (!tarball) throw new Error(`pnpm pack wrote no .tgz into ${work}`);

  writeFileSync(join(work, "package.json"), JSON.stringify({ type: "module", private: true }));
  writeFileSync(join(work, "consumer.ts"), CONSUMER);
  writeFileSync(join(work, "tsconfig.json"), JSON.stringify(TSCONFIG));
  run("pnpm", ["add", "--prefer-offline", `./${tarball}`, "zod@^4", "@types/node@^22"], work);

  run(tsc, ["-p", "."], work);
  run(process.execPath, ["consumer.ts"], work);
  console.log("The packed package installs, type-checks and runs.");
} finally {
  rmSync(work, { recursive: true, force: true });
}
