import { join } from "node:path";
import {
  type CliError,
  type CliInfo,
  type Command,
  configDir,
  defineCommand,
  defineResource,
  type Resource,
} from "@duyquangnvx/agentcli";
import { z } from "zod";
import { AUTH_ERRORS, type AuthErrors } from "./errors.ts";
import { readTokenSet } from "./store.ts";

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

/** What `ctx.auth` holds on a command that uses `auth`. */
export interface Auth {
  /** A fresh access token to send. */
  token(): Promise<string>;
  /** The error to throw when the API answered 401 to that token. */
  rejected(): Promise<CliError>;
}

/** The variables `auth`, `login`, `logout` and `status` read besides `tokenEnv`. */
export interface StoreEnv {
  readonly HOME?: string | undefined;
  readonly XDG_CONFIG_HOME?: string | undefined;
}

export interface OAuth {
  readonly login: Command;
  readonly logout: Command;
  readonly status: Command;
  readonly auth: Resource<Auth, StoreEnv, AuthErrors>;
}

const StoreEnvSchema = z.object({
  HOME: z
    .string()
    .optional()
    .describe("The home folder the token store is under (default: the user's)"),
  XDG_CONFIG_HOME: z
    .string()
    .optional()
    .describe(
      "Where the CLI's config folder, which holds the token store, is (default: ~/.config)",
    ),
});

const variableIn = (env: object, name: string): string | undefined => {
  const value: unknown = Reflect.get(env, name);
  return typeof value === "string" && value !== "" ? value : undefined;
};

const STORE_UNREADABLE =
  "The token store cannot be read: its folder or a file in it is damaged, not readable, or not a plain folder and file.";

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

export function oauth({ tokenEnv }: OAuthOptions): OAuth {
  const login = notBuilt("login", "Sign in to the API through the provider's device flow.");
  const logout = notBuilt("logout", "Sign out: revoke the stored token and clear it.");
  const signIn = { run: { command: login, input: {} } };
  const signOut = { run: { command: logout, input: {} } };
  const Env = StoreEnvSchema.extend({
    [tokenEnv]: z
      .string()
      .optional()
      .describe("A token to send instead of signing in, such as a personal access token"),
  });
  const storeDir = (cli: CliInfo, env: StoreEnv): string =>
    join(configDir(cli, { HOME: env.HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME }), "auth");

  const auth = defineResource({
    env: Env,
    errors: AUTH_ERRORS,
    create: async (ctx): Promise<Auth> => {
      const fromEnv = variableIn(ctx.env, tokenEnv);
      if (fromEnv !== undefined) {
        return {
          token: async () => fromEnv,
          rejected: async () =>
            ctx.fail("AUTH_REQUIRED", `The API rejected the token in ${tokenEnv}.`, {
              hint: `Set ${tokenEnv} to a token the API accepts, or unset it and sign in.`,
            }),
        };
      }
      const stored = await readTokenSet(storeDir(ctx.cli, ctx.env), () =>
        ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, signOut),
      );
      if (stored === null) throw ctx.fail("AUTH_REQUIRED", "Not signed in.", signIn);
      return {
        token: async () => stored.accessToken,
        rejected: async () => {
          throw new Error("rejected() against the stored Token Set is not built yet.");
        },
      };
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
