import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "..");
const tsc = join(repo, "node_modules/.bin/tsc");
const work = mkdtempSync(join(tmpdir(), "agentcli-pack-"));

const HELLO = `import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const greet = defineCommand({
  description: "Greet someone.",
  input: z.object({ name: z.string().describe("Who to greet") }),
  output: z.object({ greeting: z.string() }),
  positionals: ["name"],
  examples: [{ input: { name: "Ada" } }],
  run: ({ name }) => ({ greeting: \`Hello, \${name}\` }),
});

export const cli = createCli({ name: "hello", version: "1.0.0", commands: { greet } });
`;

const HELLO_BIN = `import { cli } from "./hello.ts";

await cli.main();
`;

const CONSUMER = `import { fileURLToPath } from "node:url";
import { createCli } from "@duyquangnvx/agentcli";
import { globalSetup, setupLineOf } from "@duyquangnvx/agentcli/setup";
import { checkConformance } from "@duyquangnvx/agentcli/testkit";
import { cli } from "./hello.ts";

const result = await cli.run(["greet", "Ada"]);
const expected = '{"greeting":"Hello, Ada"}';
if (result.stdout.trim() !== expected) {
  throw new Error(\`The packed package printed \${result.stdout}, expected \${expected}\`);
}

const packageDir = fileURLToPath(new URL("tool", import.meta.url));
const { setup, update } = globalSetup();
const tool = createCli({ name: "tool", packageDir, commands: { setup, update } });
const refused = await tool.run(["update", "--dry-run"]);
if (refused.error?.code !== "NOT_GLOBAL_INSTALL" || refused.error.hint !== setupLineOf(packageDir)) {
  throw new Error(\`update from a non-global package printed \${refused.stderr}\`);
}

const { failures } = await checkConformance({
  command: [process.execPath, fileURLToPath(new URL("hello-bin.ts", import.meta.url))],
});
if (failures.length > 0) {
  throw new Error(\`checkConformance failed the packed hello CLI: \${JSON.stringify(failures)}\`);
}
`;

const TOOL_PACKAGE = { name: "agentcli-pack-tool", version: "1.0.0" };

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
  include: ["consumer.ts", "hello.ts", "hello-bin.ts", "snippets/*.ts"],
};

const HOW_TO_DIR = "docs/how-to";
const SKILL = ".agents/skills/agent-friendly-cli/SKILL.md";

const howTos = readdirSync(join(repo, HOW_TO_DIR))
  .filter((name) => name.endsWith(".md"))
  .map((name) => `${HOW_TO_DIR}/${name}`);

const assertShipped = (installed: string): void => {
  const missing = [SKILL, ...howTos].filter((file) => !existsSync(join(installed, file)));
  if (missing.length > 0) {
    throw new Error(`The installed package lacks ${missing.join(", ")}; add them to "files".`);
  }
};

const TS_BLOCK = /^```ts\n([\s\S]*?)^```$/gm;

const writeSnippets = (installed: string, dir: string): void => {
  mkdirSync(dir);
  for (const howTo of howTos) {
    const markdown = readFileSync(join(installed, howTo), "utf8");
    for (const [i, [, code = ""]] of [...markdown.matchAll(TS_BLOCK)].entries()) {
      writeFileSync(join(dir, `${basename(howTo, ".md")}-${i + 1}.ts`), code);
    }
  }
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
  writeFileSync(join(work, "hello.ts"), HELLO);
  writeFileSync(join(work, "hello-bin.ts"), HELLO_BIN);
  mkdirSync(join(work, "tool"));
  writeFileSync(join(work, "tool/package.json"), JSON.stringify(TOOL_PACKAGE));
  writeFileSync(join(work, "tsconfig.json"), JSON.stringify(TSCONFIG));
  run("pnpm", ["add", "--prefer-offline", `./${tarball}`, "zod@^4", "@types/node@^22"], work);

  const installed = join(work, "node_modules/@duyquangnvx/agentcli");
  assertShipped(installed);
  writeSnippets(installed, join(work, "snippets"));
  execFileSync(tsc, ["-p", "."], { cwd: work, stdio: "inherit" });
  run(process.execPath, ["consumer.ts"], work);
  console.log("The packed package installs, type-checks and runs.");
} finally {
  rmSync(work, { recursive: true, force: true });
}
