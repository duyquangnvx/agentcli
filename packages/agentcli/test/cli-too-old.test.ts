import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { tempDir } from "../../../scripts/temp-dir.ts";
import { cliTooOld, createCli, defineCommand, defineResource } from "../src/index.ts";

const URL_BASE = "https://api.example.com";

const TooOld = z.object({ error: z.literal("client_too_old"), minimum: z.string() });

const api = defineResource({
  create: (ctx) => ({
    async me(): Promise<unknown> {
      const response = await ctx.fetch(`${URL_BASE}/me`);
      const body: unknown = await response.json();
      const tooOld = TooOld.safeParse(body);
      if (tooOld.success) throw cliTooOld(ctx.cli, tooOld.data.minimum);
      return body;
    },
  }),
});

const me = defineCommand({
  description: "Show who is signed in.",
  input: z.object({}),
  uses: { api },
  examples: [{ input: {} }],
  run: (_input, ctx) => ctx.api.me(),
});

const cli = createCli({ name: "todo", version: "1.4.0", commands: { me } });

const answering =
  (status: number, body: unknown): typeof fetch =>
  async () =>
    Response.json(body, { status });

const refusing = answering(400, { error: "client_too_old", minimum: "2.0.0" });

test("a CLI its server refuses as too old fails exit 1 CLI_TOO_OLD, not retryable, without declaring the code", async () => {
  const r = await cli.run(["me"], { fetch: refusing });
  expect(r.exitCode).toBe(1);
  expect(r.error).toMatchObject({ code: "CLI_TOO_OLD", retryable: false });
});

test("CLI_TOO_OLD names the minimum and the running version in its message and details", async () => {
  const r = await cli.run(["me"], { fetch: refusing });
  expect(r.error?.message).toBe(
    "todo 1.4.0 is older than 2.0.0, the oldest version its server accepts.",
  );
  expect(r.error?.details).toEqual({ minimum: "2.0.0", current: "1.4.0" });
});

async function packageNamed(name: string, registry?: string): Promise<string> {
  const dir = await tempDir("agentcli-too-old-");
  const publishConfig = registry === undefined ? {} : { publishConfig: { registry } };
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name, version: "1.4.0", ...publishConfig }),
  );
  return dir;
}

const ACME_REGISTRY = "https://npm.acme.dev/";

test("CLI_TOO_OLD's hint passes a scoped package's publishConfig.registry for its scope", async () => {
  const packageDir = await packageNamed("@acme/tool", ACME_REGISTRY);
  const tool = createCli({ name: "tool", packageFrom: packageDir, commands: { me } });
  const r = await tool.run(["me"], { fetch: refusing });
  expect(r.error?.hint).toBe(
    "Update tool to 2.0.0 or later, then re-run: `tool update` where it was installed with setup, or `npx -y --@acme:registry=https://npm.acme.dev/ @acme/tool@latest` with the same arguments.",
  );
});

test("CLI_TOO_OLD's hint passes createCli's registry over publishConfig.registry", async () => {
  const packageDir = await packageNamed("@acme/tool", "https://git.acme.dev/npm/");
  const tool = createCli({
    name: "tool",
    packageFrom: packageDir,
    registry: ACME_REGISTRY,
    commands: { me },
  });
  const r = await tool.run(["me"], { fetch: refusing });
  expect(r.error?.hint).toContain(
    "`npx -y --@acme:registry=https://npm.acme.dev/ @acme/tool@latest`",
  );
});

test("CLI_TOO_OLD's hint passes an unscoped package's registry as --registry", async () => {
  const packageDir = await packageNamed("tool", ACME_REGISTRY);
  const tool = createCli({ name: "tool", packageFrom: packageDir, commands: { me } });
  const r = await tool.run(["me"], { fetch: refusing });
  expect(r.error?.hint).toContain("`npx -y --registry=https://npm.acme.dev/ tool@latest`");
});

test("CLI_TOO_OLD's hint runs npx on the package the manifest names, not the CLI's name", async () => {
  const packageDir = await packageNamed("@acme/tool");
  const tool = createCli({ name: "tool", packageFrom: packageDir, commands: { me } });
  const r = await tool.run(["me"], { fetch: refusing });
  expect(r.error?.hint).toBe(
    "Update tool to 2.0.0 or later, then re-run: `tool update` where it was installed with setup, or `npx -y @acme/tool@latest` with the same arguments.",
  );
});

test("CLI_TOO_OLD's hint names only update for a CLI with no manifest, whose package is unknown", async () => {
  const r = await cli.run(["me"], { fetch: refusing });
  expect(r.error?.hint).toBe(
    "Update todo to 2.0.0 or later, then re-run: `todo update` where it was installed with setup.",
  );
});

test("the CLI's --schema lists CLI_TOO_OLD as a failure", () => {
  expect(cli.schema().errors?.["CLI_TOO_OLD"]).toMatchObject({ exitCode: 1 });
});
