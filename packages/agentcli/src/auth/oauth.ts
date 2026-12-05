import { z } from "zod";

import {
  type CliError,
  type CliErrorOptions,
  type Command,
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
import type { TokenStoreKind } from "./credential-store.ts";
import { ACCOUNT_ERRORS, AUTH_ERRORS, type AuthErrors, STORE_BUSY } from "./errors.ts";
import { type Grant, providerCall } from "./grant.ts";
import { loginCommand } from "./login.ts";
import { logoutCommand } from "./logout.ts";
import { missingScope, ScopeRequirement, scopeTokens } from "./scope.ts";
import { serverFlag } from "./server-flag.ts";
import {
  type EnvToken,
  NO_TOKEN,
  serverPicker,
  type SigningInEnv,
  type SigningInServer,
  type TokenVariables,
  whereFields,
  whereOf,
} from "./server-picked.ts";
import { STORE_UNREADABLE, type StoreEnv, storeUnavailable } from "./store-dir.ts";
import { expiryOf, readAccounts, readStore, type StoredAccount } from "./store.ts";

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
>(options: OAuthOptions<E, F, T, G, V>): OAuth<SigningInEnv<E, G>> {
  const { serverName, identify, tokenStore = "credential-store", scopeHint } = options;
  const { server, envToken, serverVariables } = serverPicker({ ...options, tokenStore });
  const accounts = identify !== undefined;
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
      readonly server: SigningInServer<SigningInEnv<E, G>, F, T>;
      readonly envToken: EnvToken;
    },
    named: string | undefined,
  ): Promise<Auth<SigningInEnv<E, G>>> => {
    const picked = ctx.server;
    const tokenInEnv = ctx.envToken;
    const offered = named !== undefined && tokenInEnv.kind === "absent" ? NO_TOKEN : tokenInEnv;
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
