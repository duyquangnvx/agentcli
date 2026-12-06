import { z } from "zod";

import { type Command, defineCommand, type Resource } from "../index.ts";
import { AUTH_ERRORS, type SERVER_ERRORS } from "./errors.ts";
import { logoutLineOf } from "./logout.ts";
import { type ServerPicker, type Where, whereFields, whereOf } from "./server-picked.ts";
import { readSignIns, type SignIns, signInOf, type StoredSignIn } from "./signed-in.ts";
import { openStore, storeCall } from "./store.ts";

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

const ServerStatus = z.discriminatedUnion("signedIn", [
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

type Status = z.input<typeof ServerStatus> | z.input<typeof AccountsStatus>;

const STATUS_ERRORS = {
  TOKEN_STORE_UNREADABLE: AUTH_ERRORS.TOKEN_STORE_UNREADABLE,
  TOKEN_STORE_BUSY: AUTH_ERRORS.TOKEN_STORE_BUSY,
} as const;

const isoAt = (ms: number): string => new Date(ms).toISOString();

const signInFields = ({
  expiresAt,
  scope,
}: StoredSignIn): { expiresAt?: string; scope?: string } => ({
  ...(expiresAt === undefined ? {} : { expiresAt: isoAt(expiresAt) }),
  ...(scope === undefined ? {} : { scope }),
});

const statusOf = (signIns: SignIns, where: Where, now: number): Status | "unreadable" => {
  switch (signIns.kind) {
    case "token-variable":
      return { signedIn: true, ...where, source: "env", variable: signIns.variable };
    case "unreadable":
      return "unreadable";
    case "server": {
      const { set } = signIns;
      if (set === null) return { signedIn: false, ...where };
      const signIn = signInOf(set, now);
      return signIn.kind === "expired"
        ? { signedIn: false, ...where, expiredAt: isoAt(signIn.at) }
        : { signedIn: true, ...where, source: "store", ...signInFields(set) };
    }
    case "accounts": {
      const listed = signIns.accounts.map((set) => ({ set, signIn: signInOf(set, now) }));
      return {
        signedIn: listed.some(({ signIn }) => signIn.kind === "signed-in"),
        ...where,
        source: "store",
        accounts: listed.map(({ set, signIn }) => ({
          key: set.key,
          label: set.label,
          ...signInFields(set),
          ...(signIn.kind === "expired" ? { expired: true } : {}),
        })),
      };
    }
  }
};

export interface StatusOptions<V, F, T> extends Pick<ServerPicker<V, F, T>, "server" | "envToken"> {
  readonly restated: Resource<
    undefined,
    object,
    Partial<typeof SERVER_ERRORS>,
    { server?: string | undefined }
  >;
  readonly logout: Command;
  readonly accounts: boolean;
}

/** The `status` command: what the call would sign in with, the Token Variable's token or each stored Token Set, as `readSignIns` reads it, without calling the provider. */
export function statusCommand<V, F, T>({
  server,
  envToken,
  restated,
  logout,
  accounts,
}: StatusOptions<V, F, T>): Command {
  return defineCommand({
    description: accounts
      ? "List every Account signed in to the server the environment picks, or say the token comes from the environment, without calling the provider."
      : "Say whether this CLI is signed in to the server the environment picks, and whether its token comes from the environment or the store, without calling the provider.",
    input: z.object({}),
    output: accounts ? AccountsStatus : ServerStatus,
    uses: { restated, server, envToken },
    errors: STATUS_ERRORS,
    run: async (_input, ctx) => {
      const call = storeCall(ctx, {
        command: "status",
        fail: ctx.fail,
        logoutLine: logoutLineOf(logout, ctx),
      });
      const status = statusOf(
        await readSignIns(ctx.server.store, call, ctx.envToken),
        whereOf(ctx.server),
        ctx.clock.now(),
      );
      if (status === "unreadable") throw openStore(ctx.server.store, call).damaged();
      return status;
    },
  });
}
