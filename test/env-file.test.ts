import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { z } from "zod";
import { envFilePath, envFromFile } from "../src/env.js";
import { createCli, defineCommand } from "../src/index.js";

async function fileWith(content: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "agentcli-env-"));
  const path = join(dir, ".env");
  await writeFile(path, content);
  return path;
}

test("a variable only in the file is read; the process environment wins over it", async () => {
  const path = await fileWith(
    "TOKEN=from-file\nURL=https://file\n# a comment\n",
  );
  const env = await envFromFile(path, { URL: "https://process" });
  expect(env.TOKEN).toBe("from-file");
  expect(env.URL).toBe("https://process");
});

test("an empty process value falls through to the file", async () => {
  const path = await fileWith("TOKEN=from-file\n");
  const env = await envFromFile(path, { TOKEN: "" });
  expect(env.TOKEN).toBe("from-file");
});

test("a missing file leaves the environment as it is", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentcli-env-"));
  const env = await envFromFile(join(dir, ".env"), { TOKEN: "t" });
  expect(env).toEqual({ TOKEN: "t" });
});

test("an unreadable file fails as ENV_FILE_UNREADABLE naming the path", async () => {
  // A directory stands in for an unreadable file; chmod does not deny reads on Windows.
  const dir = await mkdtemp(join(tmpdir(), "agentcli-env-"));
  const failure = await envFromFile(dir, {}).catch((error: unknown) => error);
  expect(failure).toMatchObject({
    code: "ENV_FILE_UNREADABLE",
    exitCode: 5,
    message: expect.stringContaining(dir),
  });
});

test("the file lives under XDG_CONFIG_HOME, else ~/.config, and an empty XDG_CONFIG_HOME counts as unset", () => {
  expect(envFilePath("todo", { XDG_CONFIG_HOME: "/xdg" }, "/home/ann")).toBe(
    join("/xdg", "todo", ".env"),
  );
  expect(envFilePath("todo", { XDG_CONFIG_HOME: "" }, "/home/ann")).toBe(
    join("/home/ann", ".config", "todo", ".env"),
  );
});

const deploy = defineCommand({
  description: "Deploy the app.",
  input: z.object({}),
  env: z.object({
    DEPLOY_TOKEN: z.string().min(8).describe("Token for deploys"),
  }),
  examples: [{ input: {} }],
  run: (_input, ctx) => ctx.env.DEPLOY_TOKEN.length,
});

const version = defineCommand({
  description: "Show nothing secret.",
  input: z.object({}),
  examples: [{ input: {} }],
  run: () => "ok",
});

const cli = createCli({
  name: "ship",
  version: "1.0.0",
  commands: { deploy, version },
});

test("a command reads a declared variable from the env file", async () => {
  const envFile = await fileWith("DEPLOY_TOKEN=abcdefgh\n");
  const r = await cli.run(["deploy"], { envFile });
  expect(r.envelope?.data).toBe(8);
});

test("MISSING_ENV and help name the env file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentcli-env-"));
  const envFile = join(dir, ".env");
  const missing = await cli.run(["deploy"], { envFile });
  expect(missing.envelope?.error?.code).toBe("MISSING_ENV");
  expect(missing.envelope?.error?.hint).toContain(envFile);
  const commandHelp = await cli.run(["deploy", "--help"], { envFile });
  expect(commandHelp.stdout).toContain(envFile);
  const rootHelp = await cli.run(["--help"], { envFile });
  expect(rootHelp.stdout).toContain(envFile);
});

test("a command without env never reads the file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentcli-env-"));
  const r = await cli.run(["version"], { envFile: dir });
  expect(r.envelope?.data).toBe("ok");
});

test("an invalid value from the file is never echoed", async () => {
  const envFile = await fileWith("DEPLOY_TOKEN=short\n");
  const r = await cli.run(["deploy"], { envFile });
  expect(r.envelope?.error?.code).toBe("ENV_INVALID");
  expect(`${r.stdout}\n${r.stderr}`).not.toContain("short");
});
