import { type Command, defineCommand, defineResource, type Resource } from "@duyquangnvx/agentcli";
import { z } from "zod";
import { type Auth, storedAuth } from "./auth.ts";
import { AUTH_ERRORS, type AuthErrors, PROVIDER_INVALID, STORE_BUSY } from "./errors.ts";
import { loginCommand } from "./login.ts";
import { readTokenSet } from "./store.ts";
import { STORE_UNREADABLE, type StoreEnv, StoreEnvSchema, storeDir } from "./store-dir.ts";

/** The provider's endpoints, by their RFC 8414 / RFC 8628 metadata names in camelCase. */
export interface OAuthMetadata {
  readonly tokenEndpoint: string;
  readonly deviceAuthorizationEndpoint: string;
  readonly revocationEndpoint?: string | undefined;
}

export interface OAuthOptions {
  readonly clientId: string;
  readonly metadata: OAuthMetadata;
  readonly scope?: string | undefined;
  /** The variable that holds a token to use instead of the stored one, such as `ACME_TOKEN`. */
  readonly tokenEnv: string;
}

export type { Auth } from "./auth.ts";

export interface OAuth {
  readonly login: Command;
  readonly logout: Command;
  readonly status: Command;
  readonly auth: Resource<Auth, StoreEnv, AuthErrors>;
}

const variableIn = (env: object, name: string): string | undefined => {
  const value: unknown = Reflect.get(env, name);
  return typeof value === "string" && value !== "" ? value : undefined;
};

const Status = z.discriminatedUnion("signedIn", [
  z.object({ signedIn: z.literal(false) }),
  z.object({
    signedIn: z.literal(true),
    source: z
      .enum(["env", "store"])
      .describe(
        "Where the token commands send comes from: the token variable or the stored sign-in",
      ),
    expiresAt: z.string().optional().describe("When the stored access token expires, as ISO 8601"),
  }),
]);

const notBuilt = (name: string, description: string): Command =>
  defineCommand({
    description,
    effect: "write",
    input: z.object({}),
    output: z.object({}),
    env: StoreEnvSchema,
    plan: () => ({}),
    apply: () => {
      throw new Error(`${name} is not built yet.`);
    },
  });

const HTTPS = "https:";

/** A copy of `metadata`'s endpoints, each checked to be https, since the device code and tokens go to them; later changes to `metadata` reach nothing. */
const checkedEndpoints = (metadata: OAuthMetadata): OAuthMetadata => {
  const endpoints: OAuthMetadata = Object.freeze({
    tokenEndpoint: metadata.tokenEndpoint,
    deviceAuthorizationEndpoint: metadata.deviceAuthorizationEndpoint,
    ...(metadata.revocationEndpoint === undefined
      ? {}
      : { revocationEndpoint: metadata.revocationEndpoint }),
  });
  for (const [field, url] of Object.entries(endpoints)) {
    if (typeof url !== "string" || !URL.canParse(url) || new URL(url).protocol !== HTTPS) {
      throw new Error(`oauth: metadata.${field} must be an https:// URL.`);
    }
  }
  return endpoints;
};

export function oauth({ clientId, metadata, scope, tokenEnv }: OAuthOptions): OAuth {
  const endpoints = checkedEndpoints(metadata);
  const logout = notBuilt("logout", "Sign out: revoke the stored token and clear it.");
  const signOut = { run: { command: logout, input: {} } };
  const login = loginCommand({
    client: {
      clientId,
      scope,
      tokenEndpoint: endpoints.tokenEndpoint,
      deviceAuthorizationEndpoint: endpoints.deviceAuthorizationEndpoint,
    },
    logout,
  });
  const signIn = { run: { command: login, input: {} } };
  const Env = StoreEnvSchema.extend({
    [tokenEnv]: z
      .string()
      .optional()
      .describe("A token to send instead of signing in, such as a personal access token"),
  });

  const auth = defineResource({
    env: Env,
    errors: AUTH_ERRORS,
    create: async (ctx): Promise<Auth> => {
      const fromEnv = variableIn(ctx.env, tokenEnv);
      if (fromEnv !== undefined) {
        return {
          token: async () => fromEnv,
          rejected: async (_token) =>
            ctx.fail("AUTH_REQUIRED", `The API rejected the token in ${tokenEnv}.`, {
              hint: `Set ${tokenEnv} to a token the API accepts, or unset it and sign in.`,
            }),
        };
      }
      return storedAuth({
        dir: storeDir(ctx.cli, ctx.env),
        client: { clientId, tokenEndpoint: endpoints.tokenEndpoint },
        fetch: ctx.fetch,
        clock: ctx.clock,
        signal: ctx.signal,
        fail: {
          signedOut: () => ctx.fail("AUTH_REQUIRED", "Not signed in.", signIn),
          signInAgain: () =>
            ctx.fail("AUTH_REQUIRED", "The stored sign-in can no longer be used.", signIn),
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
          invalid: (error) =>
            ctx.fail("AUTH_PROVIDER_INVALID", PROVIDER_INVALID, {
              ...(error === undefined ? {} : { details: { error } }),
            }),
        },
      });
    },
  });

  const status = defineCommand({
    description:
      "Say whether this CLI is signed in, and whether its token comes from the environment or the store, without calling the provider.",
    input: z.object({}),
    output: Status,
    env: Env,
    errors: { TOKEN_STORE_UNREADABLE: AUTH_ERRORS.TOKEN_STORE_UNREADABLE },
    run: async (_input, ctx): Promise<z.input<typeof Status>> => {
      if (variableIn(ctx.env, tokenEnv) !== undefined) return { signedIn: true, source: "env" };
      const stored = await readTokenSet(storeDir(ctx.cli, ctx.env), () =>
        ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, signOut),
      );
      if (stored === null) return { signedIn: false };
      return {
        signedIn: true,
        source: "store",
        ...(stored.expiresAt === undefined
          ? {}
          : { expiresAt: new Date(stored.expiresAt).toISOString() }),
      };
    },
  });

  return { login, logout, status, auth };
}
