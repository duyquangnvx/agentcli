import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { tempDir } from "../../../scripts/temp-dir.ts";
import { ConfigDirEnv, configDir, createCli, defineCommand, defineResource } from "../src/index.ts";

const Env = z.object({
  TOKEN: z.string().describe("API token"),
  REGION: z.string().default("eu").describe("Region"),
});

const cli = createCli({
  name: "x",
  version: "1.0.0",
  commands: {
    whoami: defineCommand({
      description: "Show the token's region.",
      input: z.object({}),
      env: Env,
      examples: [{ input: {} }],
      run: (_input, ctx) => ctx.env,
    }),
    ping: defineCommand({
      description: "Reads no environment.",
      input: z.object({}),
      examples: [{ input: {} }],
      run: () => "pong",
    }),
  },
});

const scratch = () => tempDir("agentcli-env-");

const envFileWith = async (content: string): Promise<string> => {
  const path = join(await scratch(), ".env");
  await writeFile(path, content);
  return path;
};

test("a variable only in the env file is read; # comments are ignored", async () => {
  const envFile = await envFileWith("# the operator's token\nTOKEN=from-file\n");
  const r = await cli.run(["whoami"], { env: {}, envFile });
  expect(r.data).toEqual({ TOKEN: "from-file", REGION: "eu" });
});

test("a non-empty process value wins over the file; an empty one falls through to it", async () => {
  const envFile = await envFileWith("TOKEN=from-file\nREGION=us\n");
  const r = await cli.run(["whoami"], { env: { TOKEN: "from-env", REGION: "" }, envFile });
  expect(r.data).toEqual({ TOKEN: "from-env", REGION: "us" });
});

test("a missing env file leaves the environment as it is", async () => {
  const envFile = join(await scratch(), ".env");
  expect((await cli.run(["whoami"], { env: { TOKEN: "t" }, envFile })).data).toEqual({
    TOKEN: "t",
    REGION: "eu",
  });
});

test("an env file below a regular file is no env file, as when it is missing", async () => {
  const notAFolder = join(await scratch(), "config");
  await writeFile(notAFolder, "");
  const envFile = join(notAFolder, ".env");
  expect((await cli.run(["whoami"], { env: { TOKEN: "t" }, envFile })).data).toEqual({
    TOKEN: "t",
    REGION: "eu",
  });
});

test("an unreadable env file fails exit 5 ENV_FILE_UNREADABLE naming its path", async () => {
  const envFile = await scratch();
  const r = await cli.run(["whoami"], { env: { TOKEN: "t" }, envFile });
  expect(r.exitCode).toBe(5);
  expect(r.error?.code).toBe("ENV_FILE_UNREADABLE");
  expect(r.error?.message).toContain(envFile);
});

test("a command without env never reads the env file", async () => {
  const r = await cli.run(["ping"], { env: {}, envFile: await scratch() });
  expect(r.exitCode).toBe(0);
  expect(r.data).toBe("pong");
});

test("MISSING_ENV names the env file", async () => {
  const envFile = join(await scratch(), ".env");
  expect((await cli.run(["whoami"], { env: {}, envFile })).error?.hint).toBe(
    `Set TOKEN (API token) in the environment or in ${envFile} and re-run.`,
  );
});

test("--help, --schema and --version never read the env file nor need the environment", async () => {
  const envFile = await scratch();
  for (const argv of [
    [],
    ["whoami", "--help"],
    ["--schema"],
    ["whoami", "--schema"],
    ["--version"],
  ]) {
    const r = await cli.run(argv, { env: {}, envFile });
    expect(r.error).toBeUndefined();
    expect(r.exitCode).toBe(0);
  }
});

test("configDir is $XDG_CONFIG_HOME/<name> when that is absolute, with or without HOME", () => {
  expect(configDir({ name: "x" }, { XDG_CONFIG_HOME: "/xdg" })).toBe(join("/xdg", "x"));
  expect(configDir({ name: "x" }, { HOME: "/home/op", XDG_CONFIG_HOME: "/xdg" })).toBe(
    join("/xdg", "x"),
  );
});

test("configDir falls back to $HOME/.config/<name> when XDG_CONFIG_HOME is unset or empty", () => {
  expect(configDir({ name: "x" }, { HOME: "/home/op" })).toBe(join("/home/op", ".config", "x"));
  expect(configDir({ name: "x" }, { HOME: "/home/op", XDG_CONFIG_HOME: "" })).toBe(
    join("/home/op", ".config", "x"),
  );
});

test("configDir throws, naming HOME and XDG_CONFIG_HOME, when it has neither, never reading the user's home", () => {
  for (const env of [{}, { HOME: "" }, { XDG_CONFIG_HOME: "conf" }]) {
    expect(() => configDir({ name: "x" }, env)).toThrow(/HOME.*XDG_CONFIG_HOME/);
  }
});

test("configDir ignores a relative XDG_CONFIG_HOME, as the XDG Base Directory spec requires", () => {
  for (const relative of ["conf", "./conf", "../x"]) {
    expect(configDir({ name: "x" }, { HOME: "/home/op", XDG_CONFIG_HOME: relative })).toBe(
      join("/home/op", ".config", "x"),
    );
  }
});

const where = createCli({
  name: "x",
  version: "1.0.0",
  commands: {
    where: defineCommand({
      description: "Show the config folder.",
      input: z.object({}),
      env: ConfigDirEnv,
      examples: [{ input: {} }],
      run: (_input, ctx) => configDir(ctx.cli, ctx.env),
    }),
  },
});

test("a command's relative HOME counts from the call's working folder, so configDir finds the folder under it", async () => {
  const cwd = await scratch();
  const r = await where.run(["where"], { env: { HOME: "op" }, cwd });
  expect(r.data).toBe(join(cwd, "op", ".config", "x"));
});

test("the env file never sets HOME or XDG_CONFIG_HOME, since it is found through them", async () => {
  const home = await scratch();
  const envFile = await envFileWith("HOME=/from-file\nXDG_CONFIG_HOME=/other\n");
  expect((await where.run(["where"], { env: { HOME: home }, envFile })).data).toBe(
    join(home, ".config", "x"),
  );
  expect((await where.run(["where"], { env: {}, envFile })).error?.code).toBe("INTERNAL");
});

test("under cli.run, a command finding the config folder with no HOME fails INTERNAL, saying to pass HOME in env", async () => {
  const r = await where.run(["where"], { env: {} });
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("INTERNAL");
  expect(r.error?.message).toMatch(/HOME/);
});

const Origins = z.object({
  SERVER: z.string().optional().describe("Server"),
  TOKEN: z.string().optional().describe("Token"),
  REGION: z.string().optional().describe("Region"),
  UNSET: z.string().optional().describe("Never set"),
});

const origins = defineResource({
  env: Origins,
  create: (ctx) => ({
    SERVER: ctx.envFrom("SERVER") ?? null,
    TOKEN: ctx.envFrom("TOKEN") ?? null,
    REGION: ctx.envFrom("REGION") ?? null,
    UNSET: ctx.envFrom("UNSET") ?? null,
  }),
});

const originsCli = createCli({
  name: "x",
  version: "1.0.0",
  commands: {
    origins: defineCommand({
      description: "Say where each variable comes from.",
      input: z.object({}),
      uses: { origins },
      examples: [{ input: {} }],
      run: (_input, ctx) => ctx.origins,
    }),
  },
});

test("a resource's envFrom says whether each variable comes from the environment or the env file, and whether the file holds the same value", async () => {
  const envFile = await envFileWith("SERVER=https://a\nTOKEN=from-file\nREGION=us\n");
  const r = await originsCli.run(["origins"], {
    env: { SERVER: "https://a", TOKEN: "", REGION: "eu" },
    envFile,
  });
  expect(r.data).toEqual({
    SERVER: { from: "environment", matchesFile: true },
    TOKEN: { from: "env-file", path: envFile },
    REGION: { from: "environment", matchesFile: false },
    UNSET: null,
  });
});

test("without an env file, envFrom reports every set variable as from the environment, matching no file", async () => {
  const r = await originsCli.run(["origins"], { env: { SERVER: "https://a", TOKEN: "" } });
  expect(r.data).toEqual({
    SERVER: { from: "environment", matchesFile: false },
    TOKEN: null,
    REGION: null,
    UNSET: null,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.exitCode = 0;
});

test("main reads the env file at $XDG_CONFIG_HOME/<name>/.env", async () => {
  const xdg = await scratch();
  await mkdir(join(xdg, "x"));
  await writeFile(join(xdg, "x", ".env"), "TOKEN=from-config-folder\n");
  vi.stubEnv("XDG_CONFIG_HOME", xdg);
  vi.stubEnv("TOKEN", "");
  const out: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    out.push(String(chunk));
    return true;
  });
  // process.exit never returns; the stub returns so the test can read what main wrote.
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);
  await cli.main(["whoami", "--json"]);
  expect(exit).toHaveBeenCalledWith(0);
  expect(JSON.parse(out.join(""))).toMatchObject({ TOKEN: "from-config-folder" });
});

test("envFrom throws on a variable the resource does not declare", async () => {
  const peeking = defineResource({
    env: z.object({ TOKEN: z.string().optional().describe("Token") }),
    create: (ctx) => ctx.envFrom("SERVER"),
  });
  const peekingCli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      peek: defineCommand({
        description: "Peek at an undeclared variable.",
        input: z.object({}),
        uses: { peeking },
        examples: [{ input: {} }],
        run: () => null,
      }),
    },
  });
  const r = await peekingCli.run(["peek"], { env: { SERVER: "s" } });
  expect(r.error?.code).toBe("INTERNAL");
});
