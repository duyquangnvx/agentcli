import { z } from "zod";

import {
  type CliError,
  type CliErrorOptions,
  type Command,
  ConfigDirEnv,
  defineCommand,
  defineResource,
  type EnvOf,
  type NoEnv,
  type Requiring,
  type Resource,
  type ResourceContext,
} from "../index.ts";
import { agreeing, joinedNames } from "../internal/sentence.ts";
import {
  type Account,
  accountNamed,
  ambiguous,
  type Identify,
  accountsDetails,
  NAME_AN_ACCOUNT,
  notFound,
  signedInAs,
} from "./account.ts";
import { type Auth, signInOf, storedAuth } from "./auth.ts";
import { TOKEN_STORE_ENV, type TokenStoreKind } from "./credential-store.ts";
import { ACCOUNT_ERRORS, AUTH_ERRORS, type AuthErrors, STORE_BUSY } from "./errors.ts";
import { type Grant, providerCall } from "./grant.ts";
import { loginCommand } from "./login.ts";
import { logoutCommand } from "./logout.ts";
import { missingScope, ScopeRequirement, scopeTokens } from "./scope.ts";
import { serverFlag } from "./server-flag.ts";
import { type PickedServer, serverOf, whereFields, whereOf } from "./server.ts";
import {
  configFolder,
  STORE_UNREADABLE,
  type StoreEnv,
  storeAt,
  storeUnavailable,
  tokenStoreChoice,
} from "./store-dir.ts";
import { expiryOf, readAccounts, readStore, type StoredAccount } from "./store.ts";

const NO_ENV: NoEnv = z.object({});

type SigningInEnv<E extends z.ZodObject, G extends z.ZodObject> = EnvOf<E> & EnvOf<G>;

/**
 * A Token Variable per Server. `variables` maps each to its Server's name in words a person reads, such as `{ ACME_PROD_TOKEN: "prod" }`, which help shows.
 * `pick`, given `env`'s values on each call, returns the Token Variable for the Server they pick, or `undefined` for a Server with none; only that one is read.
 */
export interface TokenVariables<E extends z.ZodObject, V extends string> {
  readonly variables: Readonly<Record<V, string>>;
  readonly pick: (env: EnvOf<E>) => NoInfer<V> | undefined;
}

/**
 * `env` holds the Server Variables, those that pick the server, declared and checked as any command's `env` (`z.object({})` for a CLI with one server).
 * `grantEnv` holds the variables signing in reads that do not pick the server, such as a hostname sent to the provider, declared and checked as `env` is.
 * `grant` gives the Device Grant that signs in to that server, called with the values of `env` and `grantEnv` on each call.
 * `serverName`, given `env`'s values on each call, names the server in words a person reads, such as `prod`, which `--server` matches as well as its origin; it never keys the store.
 * `tokenEnv` names the Token Variable, which holds a token to use instead of the stored one, such as `ACME_TOKEN`, or one per Server as `{ variables, pick }`.
 * `identify`, given the values of `env` and `grantEnv`, for a CLI that signs in as several Accounts of one server, says which Account a token just issued signs in as; without it, a server keeps one Token Set.
 * `tokenStore` is where refresh tokens are kept unless the Operator sets `AGENTCLI_TOKEN_STORE`: `credential-store`, the OS credential store, by default, or `file`, `tokens.json` in the config folder.
 * `scopeHint` writes the hint of `SCOPE_NOT_GRANTED` from the scope-tokens the sign-in lacks, for a CLI whose `login` asks for a scope something else picks, such as a variable.
 */
export interface OAuthOptions<
  E extends z.ZodObject,
  F,
  T,
  G extends z.ZodObject = NoEnv,
  V extends string = string,
> {
  readonly env: E;
  readonly grantEnv?: G | undefined;
  readonly grant: (env: SigningInEnv<E, G>) => Grant<F, T>;
  readonly serverName?: ((env: EnvOf<E>) => string) | undefined;
  readonly tokenEnv: string | TokenVariables<E, V>;
  readonly identify?: Identify<SigningInEnv<E, G>> | undefined;
  readonly tokenStore?: TokenStoreKind | undefined;
  readonly scopeHint?: ((missing: readonly string[]) => string) | undefined;
}

export type { Auth } from "./auth.ts";

export interface OAuth<V = unknown> {
  readonly login: Command;
  readonly logout: Command;
  readonly status: Command;
  readonly auth: Resource<
    Auth<V>,
    StoreEnv & V,
    AuthErrors,
    { account?: string | undefined; server?: string | undefined }
  > &
    Requiring<ScopeRequirement>;
}

const variableIn = (env: object, name: string): string | undefined => {
  const value: unknown = Reflect.get(env, name);
  return typeof value === "string" && value !== "" ? value : undefined;
};

const Where = whereFields(
  "The origin of the sign-in server the environment picks, which status reports on",
);

const FromEnv = {
  source: z.literal("env").describe("The token commands send comes from a Token Variable"),
  variable: z.string().describe("The Token Variable the token comes from"),
};

const FromStore = z
  .literal("store")
  .describe("The token commands send comes from the server's stored sign-in");

const ExpiresAtField = z
  .string()
  .optional()
  .describe("When the stored access token expires, as ISO 8601");

const ScopeField = z
  .string()
  .optional()
  .describe(
    "The scope the provider granted the stored sign-in, as it sent it; absent when it sent none or an empty one, and for a token from the environment",
  );

const Status = z.discriminatedUnion("signedIn", [
  z.object({
    signedIn: z.literal(false),
    ...Where,
    expiredAt: z
      .string()
      .optional()
      .describe(
        "When the stored access token expired, as ISO 8601, for a sign-in that has no refresh token; absent when never signed in",
      ),
  }),
  z.discriminatedUnion("source", [
    z.object({ signedIn: z.literal(true), ...Where, ...FromEnv }),
    z.object({
      signedIn: z.literal(true),
      ...Where,
      source: FromStore,
      expiresAt: ExpiresAtField,
      scope: ScopeField,
    }),
  ]),
]);

const AccountsStatus = z.discriminatedUnion("source", [
  z.object({ signedIn: z.literal(true), ...Where, ...FromEnv }),
  z.object({
    signedIn: z
      .boolean()
      .describe("Whether any Account is signed in, its access token unexpired or refreshable"),
    ...Where,
    source: FromStore,
    accounts: z
      .array(
        z.object({
          key: z.string().describe("What --account names it by"),
          label: z.string().describe("What the provider calls it, for a person to read"),
          expiresAt: ExpiresAtField,
          scope: ScopeField,
          expired: z
            .literal(true)
            .optional()
            .describe(
              "Set when the access token expired and no refresh token can renew it: sign in as this Account again",
            ),
        }),
      )
      .describe("Every Account with a stored sign-in on the server, by key"),
  }),
]);

const scopeOf = (scope: string | undefined): { scope?: string } =>
  scope === undefined ? {} : { scope };

const isoAt = (ms: number): string => new Date(ms).toISOString();

const isoOf = (expiresAt: number | undefined): { expiresAt?: string } =>
  expiresAt === undefined ? {} : { expiresAt: isoAt(expiresAt) };

interface Picked<V, F, T> extends PickedServer<F, T> {
  readonly env: V;
  readonly pickedByEnvironment: readonly string[];
}

type EnvToken =
  | { readonly kind: "used"; readonly variable: string; readonly token: string }
  | {
      readonly kind: "ignored";
      readonly variable: string;
      readonly envFile: string;
      readonly by: readonly string[];
    }
  | { readonly kind: "absent"; readonly variable: string }
  | { readonly kind: "none" };

const NONE: EnvToken = { kind: "none" };

const TOKEN_VARIABLE_PURPOSE = "instead of signing in, such as a personal access token";

interface TokenVariable {
  readonly name: string;
  readonly server: string | undefined;
}

const AccountFlag = z.object({
  account: z
    .string()
    .min(1)
    .optional()
    .describe(
      "The Account to act as, by the key or label status lists; required on a command that changes data, and when several are signed in",
    ),
});

export function oauth<
  E extends z.ZodObject,
  F,
  T,
  G extends z.ZodObject = NoEnv,
  V extends string = string,
>({
  env,
  grantEnv,
  grant,
  serverName,
  tokenEnv,
  identify,
  tokenStore = "credential-store",
  scopeHint,
}: OAuthOptions<E, F, T, G, V>): OAuth<SigningInEnv<E, G>> {
  const declaredIn = (schema: z.ZodObject, names: readonly string[]): string[] =>
    names.filter((name) => Object.hasOwn(schema.shape, name));
  const { tokenVariables, pickVariable } =
    typeof tokenEnv === "string"
      ? {
          tokenVariables: [{ name: tokenEnv, server: undefined }],
          pickVariable: (): string => tokenEnv,
        }
      : {
          tokenVariables: Object.entries<string>(tokenEnv.variables).map(
            ([name, server]): TokenVariable => ({ name, server }),
          ),
          pickVariable: tokenEnv.pick,
        };
  if (tokenVariables.length === 0) {
    throw new Error(
      "oauth: tokenEnv.variables names no Token Variable; name one for each Server that takes a token, or pass tokenEnv as one name.",
    );
  }
  const tokenNames = tokenVariables.map(({ name }) => name);
  const tokenVariableFor = (values: EnvOf<E>): string | undefined => {
    const picked = pickVariable(values);
    if (picked !== undefined && !tokenNames.includes(picked)) {
      throw new Error(
        `oauth: tokenEnv.pick returned ${picked}, which tokenEnv.variables does not name; return one of ${tokenNames.join(", ")}, or undefined for a Server with no Token Variable.`,
      );
    }
    return picked;
  };
  const readByAuth = [...Object.keys(ConfigDirEnv.shape), TOKEN_STORE_ENV, ...tokenNames];
  for (const [option, declared] of [
    ["env", env],
    ["grantEnv", grantEnv ?? NO_ENV],
  ] as const) {
    const owned = declaredIn(declared, readByAuth);
    if (owned.length > 0) {
      throw new Error(
        `oauth: ${option} declares ${owned.join(", ")}, which auth reads itself; remove ${agreeing(owned, "it", "them")} from ${option}.`,
      );
    }
  }
  const serverVariables = Object.keys(env.shape);
  const twice = declaredIn(grantEnv ?? NO_ENV, serverVariables);
  if (twice.length > 0) {
    throw new Error(
      `oauth: env and grantEnv both declare ${twice.join(", ")}; keep ${agreeing(twice, "it", "them")} in env if ${agreeing(twice, "it picks", "they pick")} the server, else in grantEnv.`,
    );
  }
  const accounts = identify !== undefined;
  const grantVariables = defineResource({
    env: grantEnv ?? NO_ENV,
    create: (ctx): EnvOf<G> => ctx.env,
  });
  const server = defineResource({
    env,
    uses: { configFolder, tokenStore: tokenStoreChoice(tokenStore), grantVariables },
    create: (ctx): Picked<SigningInEnv<E, G>, F, T> => {
      const signingIn = { ...ctx.env, ...ctx.grantVariables };
      const deviceGrant = grant(signingIn);
      const signInServer = serverOf("oauth: the Device Grant's server", deviceGrant.server);
      const name = serverName?.(ctx.env);
      if (name === "") {
        throw new Error(
          `oauth: serverName returned an empty name for ${signInServer.url}; return the name --server matches, such as prod.`,
        );
      }
      return {
        ...signInServer,
        ...(name === undefined ? {} : { name }),
        grant: deviceGrant,
        env: signingIn,
        pickedByEnvironment: serverVariables.filter((variable) => {
          const origin = ctx.envFrom(variable);
          return origin?.from === "environment" && !origin.matchesFile;
        }),
        store: storeAt(ctx.configFolder, signInServer, deviceGrant, ctx.tokenStore),
        ...(identify === undefined
          ? {}
          : { identify: (token, call) => identify(token, { ...call, env: signingIn }) }),
      };
    },
  });
  const restated = serverFlag(server, serverVariables, serverName !== undefined);
  const logout = logoutCommand({ server, accounts });
  const signOut = (
    ctx: Pick<ResourceContext, "commandLine">,
    key: string | undefined,
  ): CliErrorOptions => ({
    hint: `Run: ${ctx.commandLine(logout, key === undefined ? {} : { account: key })}`,
  });
  const login = loginCommand({
    server,
    serverVariables,
    logout,
  });
  const TokenVariablesEnv = z.object(
    Object.fromEntries(
      tokenVariables.map(({ name, server }) => [
        name,
        z
          .string()
          .optional()
          .describe(
            server === undefined
              ? `A token to send ${TOKEN_VARIABLE_PURPOSE}`
              : `A token to send to ${server} ${TOKEN_VARIABLE_PURPOSE}`,
          ),
      ]),
    ),
  );
  const tokenVariable = defineResource({
    env,
    create: (ctx): string | undefined => tokenVariableFor(ctx.env),
  });

  const envToken = defineResource({
    env: TokenVariablesEnv,
    uses: { server, tokenVariable },
    create: (ctx): EnvToken => {
      const variable = ctx.tokenVariable;
      if (variable === undefined) return NONE;
      const token = variableIn(ctx.env, variable);
      if (token === undefined) return { kind: "absent", variable };
      const origin = ctx.envFrom(variable);
      const by = ctx.server.pickedByEnvironment;
      return origin?.from === "env-file" && by.length > 0
        ? { kind: "ignored", variable, envFile: origin.path, by }
        : { kind: "used", variable, token };
    },
  });
  const signInHint = (
    ctx: Pick<ResourceContext, "commandLine">,
    found: EnvToken,
    before?: string,
  ): string =>
    [
      before,
      found.kind === "ignored"
        ? `${found.variable} in ${found.envFile} was ignored because ${joinedNames(found.by)} ${agreeing(found.by, "is", "are")} set in the environment; set ${found.variable} in the environment too, or sign in.`
        : undefined,
      found.kind === "absent"
        ? `Run: ${ctx.commandLine(login, {})}, or set ${found.variable}.`
        : `Run: ${ctx.commandLine(login, {})}`,
    ]
      .filter((part) => part !== undefined)
      .join(" ");

  const authErrors: AuthErrors & Partial<typeof ACCOUNT_ERRORS> = accounts
    ? { ...AUTH_ERRORS, ...ACCOUNT_ERRORS }
    : AUTH_ERRORS;

  const authAs = async (
    ctx: ResourceContext<typeof authErrors, unknown, unknown, z.output<ScopeRequirement>> & {
      readonly server: Picked<SigningInEnv<E, G>, F, T>;
      readonly envToken: EnvToken;
    },
    named: string | undefined,
  ): Promise<Auth<SigningInEnv<E, G>>> => {
    const picked = ctx.server;
    const tokenInEnv = ctx.envToken;
    const offered = named !== undefined && tokenInEnv.kind === "absent" ? NONE : tokenInEnv;
    const signInHere = (): CliErrorOptions => ({ hint: signInHint(ctx, offered) });
    if (tokenInEnv.kind === "used") {
      const { token: fromEnv, variable } = tokenInEnv;
      if (named !== undefined) {
        throw ctx.fail(
          "ACCOUNT_WITH_TOKEN",
          `--account names an Account, but ${variable} is set, and its token decides the Account.`,
          { hint: `Drop --account to act as ${variable}'s token, or unset ${variable}.` },
        );
      }
      return {
        env: picked.env,
        token: async () => fromEnv,
        rejected: async (_token) =>
          ctx.fail(
            "AUTH_REQUIRED",
            `The API rejected the token in ${variable}, used for ${picked.url}.`,
            {
              hint: `Set ${variable} to a token the API accepts, or unset it and sign in.`,
            },
          ),
      };
    }
    const busy = () => ctx.fail("TOKEN_STORE_BUSY", STORE_BUSY);
    const accountNow = async (): Promise<Account | undefined> => {
      if (!accounts) return undefined;
      const signedIn = await readAccounts(picked.store, {
        unreadable: () =>
          ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, {
            hint: `Run logout --account with the key of the damaged Account, or remove what is not a plain file in ${picked.store.dir} by hand.`,
          }),
        busy,
      });
      const listed = signedInAs(signedIn, picked.url);
      if (signedIn.length === 0) {
        const as = named === undefined ? "" : ` as ${named}`;
        throw ctx.fail("AUTH_REQUIRED", `Not signed in to ${picked.url}${as}.`, signInHere());
      }
      if (named !== undefined) {
        const found = accountNamed(signedIn, named);
        if (found.kind === "found") return found.account;
        if (found.kind === "ambiguous") {
          const { message, ...options } = ambiguous(named, picked.url, found.candidates);
          throw ctx.fail("ACCOUNT_AMBIGUOUS", message, options);
        }
        const { message, hint, details } = notFound(named, picked.url, signedIn);
        throw ctx.fail("ACCOUNT_NOT_FOUND", message, {
          hint: signInHint(ctx, offered, hint),
          details,
        });
      }
      const [only] = signedIn;
      if (ctx.effect === "read" && only !== undefined && signedIn.length === 1) return only;
      throw ctx.fail(
        "ACCOUNT_REQUIRED",
        ctx.effect === "read"
          ? `This call reads as one Account, named with --account, since several are signed in; ${listed}.`
          : `This call changes an Account's data, so it names that Account with --account; ${listed}.`,
        { hint: NAME_AN_ACCOUNT, details: accountsDetails(signedIn) },
      );
    };
    const account = await accountNow();
    const as = account === undefined ? "" : ` as ${account.key}`;
    const { tokens, scope } = await storedAuth({
      at: picked.store,
      account,
      grant: picked.grant,
      call: providerCall(
        ctx.fetch,
        (message, options) => ctx.fail("AUTH_PROVIDER_INVALID", message, options),
        () => ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, signOut(ctx, account?.key)),
      ),
      clock: ctx.clock,
      signal: ctx.signal,
      log: (message) => ctx.log(message),
      fail: {
        unavailable: (problem, cause) =>
          storeUnavailable(
            (message, options) => ctx.fail("TOKEN_STORE_UNAVAILABLE", message, options),
            picked.store,
            problem,
            cause,
          ),
        signedOut: () =>
          ctx.fail("AUTH_REQUIRED", `Not signed in to ${picked.url}${as}.`, signInHere()),
        signInAgain: () =>
          ctx.fail(
            "AUTH_REQUIRED",
            `The stored sign-in to ${picked.url}${as} can no longer be used.`,
            signInHere(),
          ),
        rejected: () =>
          ctx.fail("TOKEN_REJECTED", "The API rejected the access token; a fresh one is stored.", {
            hint: "Re-run the same call.",
          }),
        unreadable: (): CliError =>
          ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, signOut(ctx, account?.key)),
        busy,
      },
    });
    const needed = ctx.requires?.scope ?? [];
    const granted = scope === undefined ? undefined : scopeTokens(scope);
    const missing = granted === undefined ? [] : missingScope(needed, granted);
    if (missing.length > 0) {
      throw ctx.fail(
        "SCOPE_NOT_GRANTED",
        `The sign-in to ${picked.url}${as} was not granted the scope ${missing.join(" ")}, which this command needs.`,
        {
          hint:
            scopeHint?.(missing) ??
            `Run: ${ctx.commandLine(login, {})}, and approve the scope ${missing.join(" ")}.`,
          details: {
            needed,
            missing,
            granted,
            ...(account === undefined ? {} : { account: account.key }),
          },
        },
      );
    }
    return {
      ...tokens,
      env: picked.env,
      ...(account === undefined ? {} : { account: { key: account.key, label: account.label } }),
    };
  };
  const authUses = { restated, server, envToken };
  const auth = accounts
    ? defineResource({
        input: AccountFlag,
        requiredOn: { account: ["write", "destructive"] },
        requires: ScopeRequirement,
        uses: authUses,
        errors: authErrors,
        create: (ctx) => authAs(ctx, ctx.input.account),
      })
    : defineResource({
        input: z.object({}),
        requires: ScopeRequirement,
        uses: authUses,
        errors: authErrors,
        create: (ctx) => authAs(ctx, undefined),
      });

  const status = accounts
    ? defineCommand({
        description:
          "List every Account signed in to the server the environment picks, or say the token comes from the environment, without calling the provider.",
        input: z.object({}),
        output: AccountsStatus,
        uses: { restated, server, envToken },
        errors: {
          TOKEN_STORE_UNREADABLE: AUTH_ERRORS.TOKEN_STORE_UNREADABLE,
          TOKEN_STORE_BUSY: AUTH_ERRORS.TOKEN_STORE_BUSY,
        },
        run: async (_input, ctx): Promise<z.input<typeof AccountsStatus>> => {
          const { store } = ctx.server;
          const where = whereOf(ctx.server);
          if (ctx.envToken.kind === "used") {
            return { signedIn: true, ...where, source: "env", variable: ctx.envToken.variable };
          }
          const stored: readonly StoredAccount[] = await readAccounts(store, {
            unreadable: () =>
              ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, {
                hint: `Run logout --account with the key of the damaged Account, or remove what is not a plain file in ${store.dir} by hand.`,
              }),
            busy: () => ctx.fail("TOKEN_STORE_BUSY", STORE_BUSY),
          });
          const now = ctx.clock.now();
          const accounts = stored.map((account) => ({ account, signIn: signInOf(account, now) }));
          return {
            signedIn: accounts.some(({ signIn }) => signIn.kind === "signed-in"),
            ...where,
            source: "store",
            accounts: accounts.map(({ account, signIn }) => ({
              key: account.key,
              label: account.label,
              ...isoOf(account.expiresAt),
              ...scopeOf(account.scope),
              ...(signIn.kind === "expired" ? { expired: true } : {}),
            })),
          };
        },
      })
    : defineCommand({
        description:
          "Say whether this CLI is signed in to the server the environment picks, and whether its token comes from the environment or the store, without calling the provider.",
        input: z.object({}),
        output: Status,
        uses: { restated, server, envToken },
        errors: {
          TOKEN_STORE_UNREADABLE: AUTH_ERRORS.TOKEN_STORE_UNREADABLE,
          TOKEN_STORE_BUSY: AUTH_ERRORS.TOKEN_STORE_BUSY,
        },
        run: async (_input, ctx): Promise<z.input<typeof Status>> => {
          const where = whereOf(ctx.server);
          if (ctx.envToken.kind === "used") {
            return { signedIn: true, ...where, source: "env", variable: ctx.envToken.variable };
          }
          const store = readStore(ctx.server.store, {
            unreadable: () =>
              ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, signOut(ctx, undefined)),
            busy: () => ctx.fail("TOKEN_STORE_BUSY", STORE_BUSY),
          });
          const stored = await store.tokens();
          if (stored === null) return { signedIn: false, ...where };
          const signIn = signInOf(expiryOf(stored), ctx.clock.now());
          if (signIn.kind === "expired") {
            return { signedIn: false, ...where, expiredAt: isoAt(signIn.at) };
          }
          return {
            signedIn: true,
            ...where,
            source: "store",
            ...isoOf(stored.expiresAt),
            ...scopeOf(stored.scope),
          };
        },
      });

  return { login, logout, status, auth };
}
