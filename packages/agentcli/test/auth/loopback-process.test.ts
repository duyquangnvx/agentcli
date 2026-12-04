import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test } from "vitest";
import { z } from "zod";

import { formOf } from "../fetch-input.ts";
import { withServer } from "../local-server.ts";
import { scratch } from "./fixture.ts";

const bin = fileURLToPath(new URL("./loopback-bin.ts", import.meta.url));
const LOGIN = ["auth", "login"];
const SPAWNED_TEST_MS = 60_000;

const run = async (home: string, provider: string): Promise<unknown> => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--conditions=source", bin, ...LOGIN],
    { env: { ...process.env, XDG_CONFIG_HOME: home, ACME_PROVIDER: provider } },
  );
  return JSON.parse(stdout);
};

const challengeOf = (verifier: string): string =>
  createHash("sha256").update(verifier).digest("base64url");

test(
  "login spawns a detached listener that outlives the call, exchanges the redirect's code and stores the sign-in, and then exits",
  async () => {
    const home = await scratch();
    let challenge = "";
    const exchanged: Record<string, string>[] = [];
    await withServer(
      (request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          const body = Object.fromEntries(formOf(Buffer.concat(chunks).toString("utf8")));
          exchanged.push(body);
          const ok =
            challengeOf(body.code_verifier ?? "") === challenge && body.code === "the-code";
          response.writeHead(ok ? 200 : 400, { "content-type": "application/json" });
          response.end(
            JSON.stringify(
              ok
                ? {
                    access_token: "process-access",
                    token_type: "Bearer",
                    refresh_token: "process-refresh",
                  }
                : { error: "invalid_grant" },
            ),
          );
        });
      },
      async (provider) => {
        const started = (await run(home, provider)) as { state: string; authorizationUrl: string };
        expect(started.state).toBe("pending");

        const authorization = new URL(started.authorizationUrl);
        challenge = authorization.searchParams.get("code_challenge") ?? "";
        const redirect = new URL(authorization.searchParams.get("redirect_uri") ?? "");
        redirect.searchParams.set("code", "the-code");
        redirect.searchParams.set("state", authorization.searchParams.get("state") ?? "");
        const page = await fetch(redirect);
        expect(page.status).toBe(200);
        expect(await page.text()).toContain("Signed in");

        expect(await run(home, provider)).toEqual({ state: "signed-in", server: provider });
        const folder = `http_127.0.0.1_${new URL(provider).port}`;
        const tokens: unknown = JSON.parse(
          await readFile(join(home, "acme", "auth", folder, "tokens.json"), "utf8"),
        );
        expect(tokens).toMatchObject({ accessToken: "process-access" });
        expect(exchanged).toHaveLength(1);
        await expect(fetch(redirect)).rejects.toThrow();
      },
    );
  },
  SPAWNED_TEST_MS,
);

test(
  "login fails with the error the spawned listener met building the authorization URL, such as an issuer with no metadata",
  async () => {
    const home = await scratch();
    await withServer(
      (_request, response) => {
        response.writeHead(404);
        response.end();
      },
      async (provider) => {
        const failed = await promisify(execFile)(
          process.execPath,
          ["--conditions=source", bin, ...LOGIN],
          {
            env: {
              ...process.env,
              XDG_CONFIG_HOME: home,
              ACME_PROVIDER: provider,
              ACME_DISCOVER: "1",
            },
          },
        ).then(
          () => undefined,
          (error: unknown) => error,
        );

        const { stderr } = z.object({ stderr: z.string() }).parse(failed);
        expect(JSON.parse(stderr)).toMatchObject({
          error: { code: "AUTH_PROVIDER_INVALID", hint: expect.stringContaining(provider) },
        });
      },
    );
  },
  SPAWNED_TEST_MS,
);
