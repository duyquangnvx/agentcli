import { z } from "zod";

import {
  type CliError,
  type CliErrorOptions,
  type Command,
  defineResource,
  type Requiring,
  type Resource,
  type ResourceContext,
} from "../index.ts";
import { agreeing, joinedNames } from "../internal/sentence.ts";
import {
  type Account,
  accountsDetails,
  ambiguous,
  NAME_AN_ACCOUNT,
  notFound,
  signedInAs,
} from "./account.ts";
import { storedAuth } from "./auth-stored.ts";
import { ACCOUNT_ERRORS, AUTH_ERRORS, type AuthErrors, type SERVER_ERRORS } from "./errors.ts";
import { providerCall, SCOPE_TOKEN } from "./grant.ts";
import { logoutLineOf } from "./logout.ts";
import {
  type EnvToken,
  NO_TOKEN,
  type ServerPicker,
  type SigningInEnv,
  type SigningInServer,
} from "./server-picked.ts";
import { decideSignIn, readSignIns, type Refused } from "./signed-in.ts";
import type { StoreEnv } from "./store-place.ts";
import { openStore, type StoreCall, storeCall } from "./store.ts";

const ScopeRequirement: z.ZodObject<{ scope: z.ZodArray<z.ZodString> }> = z.object({
  scope: z
    .array(z.string().regex(SCOPE_TOKEN, "a scope-token is one or more of RFC 6749's NQCHAR"))
    .min(1, "name at least one scope-token")
    .refine((tokens) => new Set(tokens).size === tokens.length, "name each scope-token once"),
});

type ScopeRequirement = typeof ScopeRequirement;

const missingScope = (needed: readonly string[], granted: readonly string[]): readonly string[] =>
  needed.filter((token) => !granted.includes(token));

const scopeTokens = (scope: string): string[] => scope.split(" ");

/** What `ctx.auth` holds on a command that uses `auth`: its tokens, the values of `oauth()`'s `env` that picked the server, so the command calls that server's API too, and the Account the stored token signs in as on a CLI that signs in as several. */
export interface Auth<V = unknown> {
  /** A fresh access token to send, refreshed once as it nears expiry; inside `plan`, which may only read, the token as it is. */
  token(): Promise<string>;
  /** The error to throw when the API answered 401 to `token`, the one `token()` returned for that request: `TOKEN_REJECTED` once a fresh set is stored, else `AUTH_REQUIRED`. */
  rejected(token: string): Promise<CliError>;
  readonly env: V;
  readonly account?: Account | undefined;
}

export type AuthResource<V> = Resource<
  Auth<V>,
  StoreEnv & V,
  AuthErrors,
  { account?: string | undefined; server?: string | undefined }
> &
  Requiring<ScopeRequirement>;

export interface AuthResourceOptions<V, F, T> extends Pick<
  ServerPicker<V, F, T>,
  "server" | "envToken"
> {
  readonly restated: Resource<
    undefined,
    object,
    Partial<typeof SERVER_ERRORS>,
    { server?: string | undefined }
  >;
  readonly login: Command;
  readonly logout: Command;
  readonly accounts: boolean;
  readonly scopeHint?: ((missing: readonly string[]) => string) | undefined;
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

/** The `auth` Resource: the token a command sends, from the sign-in `decideSignIn` picks, refused when it was not granted the scope the command requires. */
export function authResource<E extends z.ZodObject, G extends z.ZodObject, F, T>({
  server,
  envToken,
  restated,
  login,
  logout,
  accounts,
  scopeHint,
}: AuthResourceOptions<SigningInEnv<E, G>, F, T>): AuthResource<SigningInEnv<E, G>> {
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

  type AuthContext = ResourceContext<
    typeof authErrors,
    unknown,
    unknown,
    z.output<ScopeRequirement>
  > & {
    readonly server: SigningInServer<SigningInEnv<E, G>, F, T>;
    readonly envToken: EnvToken;
  };

  interface Picked {
    readonly ctx: AuthContext;
    readonly call: StoreCall;
    readonly offered: EnvToken;
  }

  const refused = ({ ctx, call, offered }: Picked, decision: Refused): CliError => {
    const { url } = ctx.server;
    switch (decision.kind) {
      case "account-with-token": {
        const { variable } = decision;
        return ctx.fail(
          "ACCOUNT_WITH_TOKEN",
          `--account names an Account, but ${variable} is set, and its token decides the Account.`,
          { hint: `Drop --account to act as ${variable}'s token, or unset ${variable}.` },
        );
      }
      case "signed-out": {
        const as = decision.named === undefined ? "" : ` as ${decision.named}`;
        return ctx.fail("AUTH_REQUIRED", `Not signed in to ${url}${as}.`, {
          hint: signInHint(ctx, offered),
        });
      }
      case "unreadable":
        return openStore(ctx.server.store, call).damaged();
      case "account-required": {
        const listed = signedInAs(decision.signedIn, url);
        return ctx.fail(
          "ACCOUNT_REQUIRED",
          ctx.effect === "read"
            ? `This call reads as one Account, named with --account, since several are signed in; ${listed}.`
            : `This call changes an Account's data, so it names that Account with --account; ${listed}.`,
          { hint: NAME_AN_ACCOUNT, details: accountsDetails(decision.signedIn) },
        );
      }
      case "account-ambiguous": {
        const { message, ...options } = ambiguous(decision.named, url, decision.candidates);
        return ctx.fail("ACCOUNT_AMBIGUOUS", message, options);
      }
      case "account-not-found": {
        const { message, hint, details } = notFound(decision.named, url, decision.signedIn);
        return ctx.fail("ACCOUNT_NOT_FOUND", message, {
          hint: signInHint(ctx, offered, hint),
          details,
        });
      }
    }
  };

  const fromTokenVariable = (
    ctx: AuthContext,
    { variable, token }: { readonly variable: string; readonly token: string },
  ): Auth<SigningInEnv<E, G>> => ({
    env: ctx.server.env,
    token: async () => token,
    rejected: async (_token) =>
      ctx.fail(
        "AUTH_REQUIRED",
        `The API rejected the token in ${variable}, used for ${ctx.server.url}.`,
        { hint: `Set ${variable} to a token the API accepts, or unset it and sign in.` },
      ),
  });

  const fromStore = async (
    { ctx, call, offered }: Picked,
    account: Account | undefined,
  ): Promise<Auth<SigningInEnv<E, G>>> => {
    const picked = ctx.server;
    const signInHere = (): CliErrorOptions => ({ hint: signInHint(ctx, offered) });
    const as = account === undefined ? "" : ` as ${account.key}`;
    const store = openStore(picked.store, call, account);
    const { tokens, scope } = await storedAuth({
      store,
      grant: picked.grant,
      call: providerCall(
        ctx.fetch,
        (message, options) => ctx.fail("AUTH_PROVIDER_INVALID", message, options),
        () => store.damaged(),
      ),
      clock: ctx.clock,
      fail: {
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
    return { ...tokens, env: picked.env, ...(account === undefined ? {} : { account }) };
  };

  const authAs = async (
    ctx: AuthContext,
    named: string | undefined,
  ): Promise<Auth<SigningInEnv<E, G>>> => {
    const call = storeCall(ctx, {
      command: "auth",
      fail: ctx.fail,
      logoutLine: logoutLineOf(logout, ctx),
    });
    const offered = named !== undefined && ctx.envToken.kind === "absent" ? NO_TOKEN : ctx.envToken;
    const picked: Picked = { ctx, call, offered };
    const decision = decideSignIn(await readSignIns(ctx.server.store, call, ctx.envToken), {
      named,
      acting: ctx.effect === "read" ? "read" : "change",
    });
    switch (decision.kind) {
      case "token-variable":
        return fromTokenVariable(ctx, decision);
      case "token-set":
        return fromStore(picked, undefined);
      case "account":
        return fromStore(picked, decision.account);
      default:
        throw refused(picked, decision);
    }
  };
  const uses = { restated, server, envToken };
  return accounts
    ? defineResource({
        input: AccountFlag,
        requiredOn: { account: ["write", "destructive"] },
        requires: ScopeRequirement,
        uses,
        errors: authErrors,
        create: (ctx) => authAs(ctx, ctx.input.account),
      })
    : defineResource({
        input: z.object({}),
        requires: ScopeRequirement,
        uses,
        errors: authErrors,
        create: (ctx) => authAs(ctx, undefined),
      });
}
