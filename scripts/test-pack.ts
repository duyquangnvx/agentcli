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
import { join, resolve } from "node:path";

import { z } from "zod";

const repo = resolve(import.meta.dirname, "..");
const tsc = join(repo, "node_modules/typescript/bin/tsc");
const pnpmPath = z
  .string({ error: "npm_execpath is unset: run this script with pnpm test:pack." })
  .parse(process.env.npm_execpath);
const pnpm = (args: string[]): [string, string[]] =>
  /\.[cm]?js$/.test(pnpmPath) ? [process.execPath, [pnpmPath, ...args]] : [pnpmPath, args];
const PACKAGES_DIR = "packages";

const Visibility = z.object({ private: z.boolean().optional() });

const Manifest = z.object({
  name: z.string(),
  files: z.array(z.string()),
  exports: z.record(z.string(), z.json()),
  peerDependencies: z.record(z.string(), z.string()).optional(),
});
type Manifest = z.infer<typeof Manifest>;

interface Publishable {
  readonly dir: string;
  readonly manifest: Manifest;
}

const readJson = (dir: string): unknown =>
  JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));

const isPrivate = (dir: string): boolean => Visibility.parse(readJson(dir)).private === true;

const readManifest = (dir: string): Manifest => {
  const path = join(dir, "package.json");
  const parsed = Manifest.safeParse(readJson(dir));
  if (!parsed.success) throw new Error(`${path}: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
};

const publishables = (): Publishable[] =>
  readdirSync(join(repo, PACKAGES_DIR))
    .map((name) => join(repo, PACKAGES_DIR, name))
    .filter((dir) => !isPrivate(dir))
    .map((dir) => ({ dir, manifest: readManifest(dir) }));

const MANIFEST_EXPORT = "./package.json";

const entriesOf = ({ name, exports }: Manifest): string[] =>
  Object.keys(exports)
    .filter((key) => key !== MANIFEST_EXPORT)
    .map((key) => `${name}${key.slice(1)}`);

const consumerOf = (names: readonly string[]): string =>
  names
    .map(
      (name, i) =>
        `import * as entry${i} from "${name}";\nexport type Entry${i} = typeof entry${i};\n`,
    )
    .join("");

const SETUP_ENTRY = "@duyquangnvx/agentcli/setup";

// npm rejects the name before it reaches a registry, so the CliError setup throws shows whether the entries share one kernel.
const SETUP_CLI = `import { join } from "node:path";
import { createCli } from "@duyquangnvx/agentcli";
import { globalSetup, skillHeaderOf } from "${SETUP_ENTRY}";

const packageDir = join(import.meta.dirname, "tool");
const cli = createCli({ name: "tool", packageFrom: packageDir, commands: { ...globalSetup() } });
for (const command of ["setup", "update"]) {
  const help = await cli.run([command, "--help"]);
  if (help.exitCode !== 0 || !help.stdout.startsWith(\`Usage: tool \${command}\`)) {
    throw new Error(\`\${command} --help failed: \${help.stdout}\${help.stderr}\`);
  }
}
const headerCli = createCli({
  name: "header",
  packageFrom: join(import.meta.dirname, "header"),
  commands: {},
});
const header = skillHeaderOf(headerCli);
if (!header.body.includes("!\`header --version")) {
  throw new Error(\`skillHeaderOf did not call the bin: \${header.body}\`);
}
const failed = await cli.run(["setup", "--dry-run"], {
  env: { HOME: join(import.meta.dirname, "home") },
});
if (failed.error?.code !== "NPM_FAILED") {
  throw new Error(\`setup's CliError lost its code, so its entry bundled a second kernel: \${failed.stderr}\`);
}
`;

const TESTKIT_ENTRY = "@duyquangnvx/agentcli/testkit";

const SMALL_CLI = `import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const greet = defineCommand({
  description: "Greet someone.",
  input: z.object({ name: z.string().describe("Who to greet") }),
  positionals: ["name"],
  examples: [{ input: { name: "Ada" } }],
  run: ({ name }) => ({ greeting: \`Hello, \${name}\` }),
});
const ping = defineCommand({ description: "Answer pong.", input: z.object({}), run: () => "pong" });

await createCli({ name: "small", version: "1.0.0", commands: { greet, ping } }).main();
`;

const TESTKIT_CHECK = `import { join } from "node:path";
import { checkConformance } from "${TESTKIT_ENTRY}";

const { ran, failures } = await checkConformance({
  command: [process.execPath, join(import.meta.dirname, "small-cli.ts")],
});
if (failures.length > 0 || !ran.includes("stdout-json")) {
  throw new Error(\`checkConformance on the small CLI: ran \${ran.join(", ")}; \${JSON.stringify(failures)}\`);
}
`;

const INSTALLED_SMALL = { name: "@acme/small", version: "1.0.0", bin: { small: "small-cli.ts" } };

const INSTALL_CHECK = `import { join } from "node:path";
import { checkInstall } from "${TESTKIT_ENTRY}";

checkInstall(join(import.meta.dirname, "small"));
`;

const AUTH_ENTRY = "@duyquangnvx/agentcli/auth";

const AUTH_CLI = `import { join } from "node:path";
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { oauth, deviceGrant } from "${AUTH_ENTRY}";
import { z } from "zod";

const { login, logout, status, auth } = oauth({
  env: z.object({}),
  grant: () =>
    deviceGrant({
      clientId: "acme-cli",
      metadata: {
        tokenEndpoint: "https://id.example.com/token",
        deviceAuthorizationEndpoint: "https://id.example.com/device",
      },
    }),
  tokenEnv: "ACME_TOKEN",
});
const whoami = defineCommand({
  description: "Show the token's length.",
  input: z.object({}),
  uses: { auth },
  run: async (_input, ctx) => ({ length: (await ctx.auth.token()).length }),
});
const cli = createCli({ name: "acme", version: "1.0.0", commands: { login, logout, status, whoami } });
const env = { XDG_CONFIG_HOME: join(import.meta.dirname, "config") };
const signedOut = await cli.run(["status"], { env });
if (JSON.stringify(signedOut.data) !== JSON.stringify({ signedIn: false, server: "https://id.example.com" })) {
  throw new Error(\`status signed out: \${signedOut.stdout}\${signedOut.stderr}\`);
}
const required = await cli.run(["whoami"], { env });
if (required.error?.code !== "AUTH_REQUIRED" || !required.error.hint?.includes("Run: acme login")) {
  throw new Error(\`auth's CliError lost its code or hint, so its entry bundled a second kernel: \${required.stderr}\`);
}
`;

const HTTP_ENTRY = "@duyquangnvx/agentcli/http";

const HTTP_CLI = `import { createCli, defineCommand, defineResource } from "@duyquangnvx/agentcli";
import { bearer, HTTP_ERRORS, httpApi, pathOn } from "${HTTP_ENTRY}";
import { z } from "zod";

const BASE_URL = "https://api.example.com/v1";
const api = defineResource({
  errors: HTTP_ERRORS,
  create: (ctx) =>
    httpApi({
      apiName: "Acme",
      baseUrl: BASE_URL,
      fetch: ctx.fetch,
      fail: ctx.fail,
      credentials: bearer({
        token: async () => "t",
        rejected: async () => ctx.fail("UNAUTHORIZED", "refused"),
      }),
    }),
});
const get = defineCommand({
  description: "GET a path.",
  input: z.object({ path: z.templateLiteral(["/", z.string()]).describe("The path") }),
  positionals: ["path"],
  uses: { api },
  run: ({ path }, ctx) => ctx.api.request({ path, output: z.object({ id: z.number() }) }),
});
const cli = createCli({ name: "acme", version: "1.0.0", commands: { get } });
const sent: string[] = [];
const fetch = async (input: string | URL | Request) => {
  sent.push(String(input));
  return Response.json({ id: 7 });
};
const ok = await cli.run(["get", "/things/7"], { fetch });
if (JSON.stringify(ok.data) !== JSON.stringify({ id: 7 }) || sent[0] !== \`\${BASE_URL}/things/7\`) {
  throw new Error(\`http GET: \${ok.stdout}\${ok.stderr} sent to \${sent.join(", ")}\`);
}
const off = await cli.run(["get", "/../x"], { fetch });
if (off.exitCode !== 2 || off.error?.code !== "OFF_ORIGIN" || sent.length !== 1) {
  throw new Error(\`http off-origin: \${off.stderr}\`);
}
if (pathOn(BASE_URL).safeParse("/../x").success) throw new Error("pathOn took /../x");
`;

const TOOL_MANIFEST = { name: "NOT A VALID NAME", version: "1.0.0" };

const HEADER_MANIFEST = {
  name: "header",
  version: "1.0.0",
  bin: "./header.js",
  agentcli: { docs: "docs" },
};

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
  include: ["*.ts"],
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

const KERNEL_PACKAGE = "@duyquangnvx/agentcli";
const CONTRACT = "docs/reference/contract.md";

const assertContractShipped = (installed: string): void => {
  if (!existsSync(join(installed, CONTRACT))) {
    throw new Error(`The installed ${KERNEL_PACKAGE} lacks ${CONTRACT}, the runtime contract.`);
  }
};

const packInto = (work: string, { dir }: Publishable): string => {
  const before = new Set(readdirSync(work));
  const manifest = join(dir, "package.json");
  const declared = readFileSync(manifest, "utf8");
  run(...pnpm(["pack", "--pack-destination", work]), dir);
  if (readFileSync(manifest, "utf8") !== declared) {
    throw new Error(
      `Building rewrote ${manifest}: its exports must match the entries in tsdown.config.ts. Edit the entries there, run pnpm build, and commit the rewritten package.json.`,
    );
  }
  const tarball = readdirSync(work).find((name) => name.endsWith(".tgz") && !before.has(name));
  if (!tarball) throw new Error(`pnpm pack wrote no .tgz for ${dir} into ${work}`);
  return tarball;
};

const testPack = (packages: readonly Publishable[]): void => {
  const work = mkdtempSync(join(tmpdir(), "agentcli-pack-"));
  const dists = packages.map(({ dir }) => join(dir, "dist"));
  const names = new Set(packages.map(({ manifest }) => manifest.name));
  const entries = new Set(packages.flatMap(({ manifest }) => entriesOf(manifest)));
  try {
    for (const dist of dists) rmSync(dist, { recursive: true, force: true });
    const tarballs = packages.map((publishable) => packInto(work, publishable));

    writeFileSync(join(work, "package.json"), JSON.stringify({ type: "module", private: true }));
    writeFileSync(join(work, "consumer.ts"), consumerOf([...entries]));
    if (entries.has(SETUP_ENTRY)) {
      writeFileSync(join(work, "setup-cli.ts"), SETUP_CLI);
      mkdirSync(join(work, "tool"));
      writeFileSync(join(work, "tool", "package.json"), JSON.stringify(TOOL_MANIFEST));
      mkdirSync(join(work, "header", "docs"), { recursive: true });
      writeFileSync(join(work, "header", "package.json"), JSON.stringify(HEADER_MANIFEST));
      writeFileSync(join(work, "header", "docs", "README.md"), "# Header\n");
    }
    if (entries.has(TESTKIT_ENTRY)) {
      writeFileSync(join(work, "small-cli.ts"), SMALL_CLI);
      writeFileSync(join(work, "testkit-check.ts"), TESTKIT_CHECK);
      mkdirSync(join(work, "small"));
      writeFileSync(join(work, "small", "package.json"), JSON.stringify(INSTALLED_SMALL));
      writeFileSync(join(work, "small", "small-cli.ts"), SMALL_CLI);
      writeFileSync(join(work, "install-check.ts"), INSTALL_CHECK);
    }
    if (entries.has(AUTH_ENTRY)) writeFileSync(join(work, "auth-cli.ts"), AUTH_CLI);
    if (entries.has(HTTP_ENTRY)) writeFileSync(join(work, "http-cli.ts"), HTTP_CLI);
    writeFileSync(join(work, "tsconfig.json"), JSON.stringify(TSCONFIG));
    const peers = packages
      .flatMap(({ manifest }) => Object.entries(manifest.peerDependencies ?? {}))
      .filter(([peer]) => !names.has(peer))
      .map(([peer, range]) => `${peer}@${range}`);
    const local = tarballs.map((tarball) => `./${tarball}`);
    run(...pnpm(["add", "--prefer-offline", ...local, ...new Set(peers), "@types/node@^22"]), work);

    for (const { manifest } of packages) {
      assertShipped(join(work, "node_modules", manifest.name), manifest);
    }
    if (names.has(KERNEL_PACKAGE))
      assertContractShipped(join(work, "node_modules", KERNEL_PACKAGE));
    execFileSync(process.execPath, [tsc, "-p", "."], { cwd: work, stdio: "inherit" });
    run(process.execPath, ["consumer.ts"], work);
    if (entries.has(SETUP_ENTRY)) run(process.execPath, ["setup-cli.ts"], work);
    if (entries.has(TESTKIT_ENTRY)) run(process.execPath, ["install-check.ts"], work);
    if (entries.has(TESTKIT_ENTRY) && process.platform !== "win32")
      run(process.execPath, ["testkit-check.ts"], work);
    if (entries.has(AUTH_ENTRY)) run(process.execPath, ["auth-cli.ts"], work);
    if (entries.has(HTTP_ENTRY)) run(process.execPath, ["http-cli.ts"], work);
    console.log(`The packed ${[...entries].join(", ")} install, type-check and run.`);
  } finally {
    rmSync(work, { recursive: true, force: true });
    for (const dist of dists) rmSync(dist, { recursive: true, force: true });
  }
};

testPack(publishables());
