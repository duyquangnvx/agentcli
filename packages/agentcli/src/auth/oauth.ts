import { z } from "zod";

import {
  type Command,
  ConfigDirEnv,
  defineCommand,
  defineResource,
  type EnvOf,
  type Resource,
} from "../index.ts";
import { type Auth, storedAuth } from "./auth.ts";
import { AUTH_ERRORS, type AuthErrors, PROVIDER_INVALID, STORE_BUSY } from "./errors.ts";
import type { DeviceGrant } from "./grant.ts";
import { loginCommand } from "./login.ts";
import { logoutCommand } from "./logout.ts";
import { type PickedServer, serverOf } from "./server.ts";
import { configFolder, STORE_UNREADABLE, type StoreEnv, storeAt } from "./store-dir.ts";
import { readStore } from "./store.ts";

/**
 * `env` holds the variables that pick the server, declared and checked as any command's `env` (`z.object({})` for a CLI with one server), and `grant` gives the Device Grant that signs in to that server, called with `env`'s values on each call.
 * `tokenEnv` names the variable that holds a token to use instead of the stored one, such as `ACME_TOKEN`.
 */
export interface OAuthOptions<E extends z.ZodObject, F, T> {
  readonly env: E;
  readonly grant: (env: EnvOf<E>) => DeviceGrant<F, T>;
  readonly tokenEnv: string;
}

export type { Auth } from "./auth.ts";

export interface OAuth<V = unknown> {
  readonly login: Command;
  readonly logout: Command;
  readonly status: Command;
  readonly auth: Resource<Auth<V>, StoreEnv & V, AuthErrors>;
}

const variableIn = (env: object, name: string): string | undefined => {
  const value: unknown = Reflect.get(env, name);
  return typeof value === "string" && value !== "" ? value : undefined;
};

const ServerField = z
  .string()
  .describe("The origin of the sign-in server the environment picks, which status reports on");

const Status = z.discriminatedUnion("signedIn", [
  z.object({ signedIn: z.literal(false), server: ServerField }),
  z.object({
    signedIn: z.literal(true),
    server: ServerField,
    source: z
      .enum(["env", "store"])
      .describe(
        "Where the token commands send comes from: the token variable or the server's stored sign-in",
      ),
    expiresAt: z.string().optional().describe("When the stored access token expires, as ISO 8601"),
  }),
]);

interface Picked<V, F, T> extends PickedServer<F, T> {
  readonly env: V;
}

export function oauth<E extends z.ZodObject, F, T>({
  env,
  grant,
  tokenEnv,
}: OAuthOptions<E, F, T>): OAuth<EnvOf<E>> {
  const owned = [...Object.keys(ConfigDirEnv.shape), tokenEnv].filter((name) =>
    Object.hasOwn(env.shape, name),
  );
  if (owned.length > 0) {
    throw new Error(
      `oauth: env declares ${owned.join(", ")}, which auth reads itself; remove ${owned.length === 1 ? "it" : "them"} from env.`,
    );
  }
  const server = defineResource({
    env,
    uses: { configFolder },
    create: (ctx): Picked<EnvOf<E>, F, T> => {
      const picked = grant(ctx.env);
      const at = serverOf("oauth: the Device Grant's server", picked.server);
      return {
        ...at,
        grant: picked,
        env: ctx.env,
        store: storeAt(ctx.configFolder, at, picked),
      };
    },
  });
  const logout = logoutCommand({ server });
  const signOut = { run: { command: logout, input: {} } };
  const login = loginCommand({
    server,
    serverVariables: Object.keys(env.shape),
    logout,
  });
  const signIn = { run: { command: login, input: {} } };
  const Env = z.object({
    [tokenEnv]: z
      .string()
      .optional()
      .describe("A token to send instead of signing in, such as a personal access token"),
  });

  const auth = defineResource({
    env: Env,
    uses: { server },
    errors: AUTH_ERRORS,
    create: async (ctx): Promise<Auth<EnvOf<E>>> => {
      const picked = ctx.server;
      const fromEnv = variableIn(ctx.env, tokenEnv);
      if (fromEnv !== undefined) {
        return {
          env: picked.env,
          token: async () => fromEnv,
          rejected: async (_token) =>
            ctx.fail(
              "AUTH_REQUIRED",
              `The API rejected the token in ${tokenEnv}, used for ${picked.origin}.`,
              {
                hint: `Set ${tokenEnv} to a token the API accepts, or unset it and sign in.`,
              },
            ),
        };
      }
      const tokens = await storedAuth({
        at: picked.store,
        grant: picked.grant,
        fetch: ctx.fetch,
        clock: ctx.clock,
        signal: ctx.signal,
        fail: {
          signedOut: () => ctx.fail("AUTH_REQUIRED", `Not signed in to ${picked.origin}.`, signIn),
          signInAgain: () =>
            ctx.fail(
              "AUTH_REQUIRED",
              `The stored sign-in to ${picked.origin} can no longer be used.`,
              signIn,
            ),
          rejected: () =>
            ctx.fail(
              "TOKEN_REJECTED",
              "The API rejected the access token; a fresh one is stored.",
              {
                hint: "Re-run the same call.",
              },
            ),
          unreadable: () => ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, signOut),
          busy: () => ctx.fail("TOKEN_STORE_BUSY", STORE_BUSY),
          invalid: ({ error, hint } = {}) =>
            ctx.fail("AUTH_PROVIDER_INVALID", PROVIDER_INVALID, {
              ...(error === undefined ? {} : { details: { error } }),
              ...(hint === undefined ? {} : { hint }),
            }),
        },
      });
      return { ...tokens, env: picked.env };
    },
  });

  const status = defineCommand({
    description:
      "Say whether this CLI is signed in to the server the environment picks, and whether its token comes from the environment or the store, without calling the provider.",
    input: z.object({}),
    output: Status,
    env: Env,
    uses: { server },
    errors: {
      TOKEN_STORE_UNREADABLE: AUTH_ERRORS.TOKEN_STORE_UNREADABLE,
      TOKEN_STORE_BUSY: AUTH_ERRORS.TOKEN_STORE_BUSY,
    },
    run: async (_input, ctx): Promise<z.input<typeof Status>> => {
      const { origin } = ctx.server;
      if (variableIn(ctx.env, tokenEnv) !== undefined) {
        return { signedIn: true, server: origin, source: "env" };
      }
      const store = readStore(ctx.server.store, {
        unreadable: () => ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, signOut),
        busy: () => ctx.fail("TOKEN_STORE_BUSY", STORE_BUSY),
      });
      const stored = await store.tokens();
      if (stored === null) return { signedIn: false, server: origin };
      return {
        signedIn: true,
        server: origin,
        source: "store",
        ...(stored.expiresAt === undefined
          ? {}
          : { expiresAt: new Date(stored.expiresAt).toISOString() }),
      };
    },
  });

  return { login, logout, status, auth };
}
