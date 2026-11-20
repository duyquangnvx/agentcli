import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Cli, type Clock, createCli, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";
import { oauth } from "../src/index.ts";

export const TOKEN_ENV = "ACME_TOKEN";
export const CLI_NAME = "acme";
export const EPOCH_MS = 1_800_000_000_000;

export const scratch = (): Promise<string> => mkdtemp(join(tmpdir(), "agentcli-auth-"));

/** The scratch config home's `auth/` folder for the fixture CLI. */
export const authDir = (configHome: string): string => join(configHome, CLI_NAME, "auth");

/** Writes `contents` as the fixture CLI's `tokens.json` under `configHome`, as a past sign-in left it. */
export const storeTokens = async (configHome: string, contents: unknown): Promise<string> => {
  await mkdir(authDir(configHome), { recursive: true });
  const path = join(authDir(configHome), "tokens.json");
  await writeFile(path, typeof contents === "string" ? contents : JSON.stringify(contents));
  return path;
};

/** A clock whose sleeps pass at once, recording each. */
export function fakeClock(start = EPOCH_MS) {
  let now = start;
  const sleeps: number[] = [];
  const clock: Clock = {
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
  };
  return { clock, sleeps, pass: (ms: number) => (now += ms) };
}

/** A fetch that records every request and answers none. */
export function noServer() {
  const requests: string[] = [];
  const fetch: typeof globalThis.fetch = async (input) => {
    requests.push(String(input));
    throw new TypeError("fetch failed", { cause: new Error("no server in this test") });
  };
  return { fetch, requests };
}

export const { login, logout, status, auth } = oauth({
  clientId: "acme-cli",
  scope: "read write",
  metadata: {
    tokenEndpoint: "https://id.example.com/token",
    deviceAuthorizationEndpoint: "https://id.example.com/device",
  },
  tokenEnv: TOKEN_ENV,
});

const api = defineCommand({
  description: "Call the API with the Operator's token.",
  input: z.object({
    reject: z.boolean().default(false).describe("Act as if the API answered 401"),
  }),
  uses: { auth },
  run: async ({ reject }, ctx) => {
    if (reject) throw await ctx.auth.rejected();
    return { token: await ctx.auth.token() };
  },
});

/** Each time `change`'s plan ran, so a test sees whether a failure came before it. */
export const plans: number[] = [];

const change = defineCommand({
  description: "Change something with the Operator's token.",
  input: z.object({}),
  output: z.object({ planned: z.boolean() }),
  effect: "write",
  uses: { auth },
  plan: () => {
    plans.push(plans.length);
    return { planned: true };
  },
  apply: (planned) => planned,
});

export const cli: Cli = createCli({
  name: CLI_NAME,
  version: "1.0.0",
  commands: { auth: { login, logout, status }, api, change },
});
