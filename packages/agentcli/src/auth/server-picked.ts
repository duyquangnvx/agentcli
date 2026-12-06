import { z } from "zod";

import { ConfigDirEnv, defineResource, type EnvOf, type NoEnv, type Resource } from "../index.ts";
import { agreeing } from "../internal/sentence.ts";
import type { Account, Identify } from "./account.ts";
import { TOKEN_STORE_ENV, type TokenStoreKind } from "./credential-store.ts";
import type { Grant, ProviderCall } from "./grant.ts";
import { type Server, serverOf } from "./server.ts";
import { configFolder, type StorePlace, storePlace, tokenStoreChoice } from "./store-place.ts";

type CallResource<O> = Resource<O, object, Readonly<Record<never, never>>>;

/** A server picked for one call, with its Device Grant, where its store is, the name `serverName` gives it, and, on a CLI that signs in as several Accounts, the CLI's `identify` with the call's env. */
export interface PickedServer<F, T> extends Server {
  readonly name?: string | undefined;
  readonly grant: Grant<F, T>;
  readonly store: StorePlace<F, T>;
  readonly identify?: ((token: string, call: ProviderCall) => Promise<Account>) | undefined;
}

/** The Resource that picks the server for one call from the CLI's `env`, and the one place its store is found. */
export type ServerResource<F, T> = CallResource<PickedServer<F, T>>;

/** A picked server as `--server` matches it and `login` and `status` print it: its URL, and its name when the CLI gives one. */
export type NamedServer = Pick<PickedServer<unknown, unknown>, "url" | "name">;

/** The output fields saying where a call acts: `server`, its URL, which `described` describes, and `serverName`. */
export const whereFields = (
  described: string,
): { readonly server: z.ZodString; readonly serverName: z.ZodOptional<z.ZodString> } => ({
  server: z.string().describe(described),
  serverName: z
    .string()
    .optional()
    .describe(
      "What the CLI calls the server, which --server matches too; absent when the CLI gives no name",
    ),
});

export type Where = z.input<z.ZodObject<ReturnType<typeof whereFields>>>;

/** Where a call acts, as `whereFields` declares it. */
export const whereOf = ({ url, name }: NamedServer): Where =>
  name === undefined ? { server: url } : { server: url, serverName: name };

export type SigningInEnv<E extends z.ZodObject, G extends z.ZodObject> = EnvOf<E> & EnvOf<G>;

/**
 * A Token Variable per Server. `variables` maps each to its Server's name in words a person reads, such as `{ ACME_PROD_TOKEN: "prod" }`, which help shows.
 * `pick`, given `env`'s values on each call, returns the Token Variable for the Server they pick, or `undefined` for a Server with none; only that one is read.
 */
export interface TokenVariables<E extends z.ZodObject, V extends string> {
  readonly variables: Readonly<Record<V, string>>;
  readonly pick: (env: EnvOf<E>) => NoInfer<V> | undefined;
}

export interface SigningInServer<V, F, T> extends PickedServer<F, T> {
  readonly env: V;
  readonly pickedByEnvironment: readonly string[];
}

export type EnvToken =
  | { readonly kind: "used"; readonly variable: string; readonly token: string }
  | {
      readonly kind: "ignored";
      readonly variable: string;
      readonly envFile: string;
      readonly by: readonly string[];
    }
  | { readonly kind: "absent"; readonly variable: string }
  | { readonly kind: "none" };

export const NO_TOKEN: EnvToken = { kind: "none" };

export interface ServerPicking<
  E extends z.ZodObject,
  F,
  T,
  G extends z.ZodObject,
  V extends string,
> {
  readonly env: E;
  readonly grantEnv?: G | undefined;
  readonly grant: (env: SigningInEnv<E, G>) => Grant<F, T>;
  readonly serverName?: ((env: EnvOf<E>) => string) | undefined;
  readonly tokenEnv: string | TokenVariables<E, V>;
  readonly identify?: Identify<SigningInEnv<E, G>> | undefined;
  readonly tokenStore: TokenStoreKind;
}

export interface ServerPicker<V, F, T> {
  readonly server: CallResource<SigningInServer<V, F, T>>;
  readonly envToken: CallResource<EnvToken>;
  readonly serverVariables: readonly string[];
}

const NO_ENV: NoEnv = z.object({});

const TOKEN_VARIABLE_PURPOSE = "instead of signing in, such as a personal access token";

interface TokenVariable {
  readonly name: string;
  readonly server: string | undefined;
}

const variableIn = (env: object, name: string): string | undefined => {
  const value: unknown = Reflect.get(env, name);
  return typeof value === "string" && value !== "" ? value : undefined;
};

const declaredIn = (schema: z.ZodObject, names: readonly string[]): string[] =>
  names.filter((name) => Object.hasOwn(schema.shape, name));

/** Throws, naming the option to fix, when `tokenEnv` names no Token Variable, `env` or `grantEnv` declares a variable auth reads itself, or both declare one. */
export function serverPicker<E extends z.ZodObject, F, T, G extends z.ZodObject, V extends string>({
  env,
  grantEnv,
  grant,
  serverName,
  tokenEnv,
  identify,
  tokenStore,
}: ServerPicking<E, F, T, G, V>): ServerPicker<SigningInEnv<E, G>, F, T> {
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
  const grantVariables = defineResource({
    env: grantEnv ?? NO_ENV,
    create: (ctx): EnvOf<G> => ctx.env,
  });
  const server = defineResource({
    env,
    uses: { configFolder, tokenStore: tokenStoreChoice(tokenStore), grantVariables },
    create: (ctx): SigningInServer<SigningInEnv<E, G>, F, T> => {
      const signingIn = { ...ctx.env, ...ctx.grantVariables };
      const deviceGrant = grant(signingIn);
      const signInServer = serverOf("oauth: the Grant", deviceGrant);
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
        store: storePlace(
          ctx.configFolder,
          signInServer.url,
          deviceGrant,
          ctx.tokenStore,
          identify !== undefined,
        ),
        ...(identify === undefined
          ? {}
          : { identify: (token, call) => identify(token, { ...call, env: signingIn }) }),
      };
    },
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
      if (variable === undefined) return NO_TOKEN;
      const token = variableIn(ctx.env, variable);
      if (token === undefined) return { kind: "absent", variable };
      const origin = ctx.envFrom(variable);
      const by = ctx.server.pickedByEnvironment;
      return origin?.from === "env-file" && by.length > 0
        ? { kind: "ignored", variable, envFile: origin.path, by }
        : { kind: "used", variable, token };
    },
  });
  return { server, envToken, serverVariables };
}
