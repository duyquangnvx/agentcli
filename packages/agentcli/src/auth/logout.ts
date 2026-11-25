import { z } from "zod";

import { CliError, type Command, ConfigDirEnv, type Context, defineCommand } from "../index.ts";
import { AUTH_ERRORS, STORE_BUSY } from "./errors.ts";
import type { Server, ServerResource } from "./server.ts";
import { STORE_UNREADABLE, type StoreEnv, storeDir } from "./store-dir.ts";
import { openStore, type StoreFile, type TokenSet } from "./store.ts";
import { form, post } from "./token-endpoint.ts";

const LOGOUT_ERRORS = {
  TOKEN_STORE_UNREADABLE: AUTH_ERRORS.TOKEN_STORE_UNREADABLE,
  TOKEN_STORE_BUSY: AUTH_ERRORS.TOKEN_STORE_BUSY,
} as const;
type LogoutErrors = typeof LOGOUT_ERRORS;

const OK = 200;

export interface LogoutOptions {
  readonly clientId: string;
  readonly server: ServerResource;
}

const Plan = z.object({
  revoke: z.boolean().describe("Whether logout would ask the provider to revoke the stored token"),
  clear: z.boolean().describe("Whether there is a stored sign-in or pending flow to clear"),
});
type Plan = z.infer<typeof Plan>;

const Logout = z.object({
  revoked: z.boolean().describe("Whether the provider confirmed it revoked the stored token"),
  cleared: z
    .boolean()
    .describe(
      "Whether a stored sign-in or pending flow was cleared; false when already signed out",
    ),
});
type Logout = z.input<typeof Logout>;

const stored = (file: StoreFile<unknown>): boolean => file.kind !== "absent";

/** The token to revoke: only from a whole store, since a damaged file beside a valid one means the store cannot be trusted. */
const revocable = (tokens: StoreFile<TokenSet>, device: StoreFile<unknown>): TokenSet | undefined =>
  tokens.kind === "found" && device.kind !== "damaged" ? tokens.value : undefined;

export function logoutCommand({ clientId, server }: LogoutOptions): Command {
  type Ctx = Context<LogoutErrors, StoreEnv> & { readonly server: Server };

  const storeOf = (ctx: Ctx) => {
    const dir = storeDir(ctx.cli, ctx.env, ctx.server);
    return openStore(
      dir,
      {
        unreadable: (): CliError =>
          ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, {
            hint: `Remove what is not a plain file in ${dir} by hand, then run logout again.`,
          }),
        busy: () => ctx.fail("TOKEN_STORE_BUSY", STORE_BUSY),
      },
      ctx,
    );
  };

  /** Asks the provider to revoke the refresh token, else the access token (RFC 7009 §2.1); a failure is logged, since clearing the store signs out either way. */
  const revoke = async (ctx: Ctx, endpoint: string, set: TokenSet): Promise<boolean> => {
    const [token, hint] =
      set.refreshToken === undefined
        ? [set.accessToken, "access_token"]
        : [set.refreshToken, "refresh_token"];
    try {
      const response = await post(
        ctx.fetch,
        endpoint,
        form({ token, token_type_hint: hint, client_id: clientId }),
      );
      if (response.status === OK) return true;
      ctx.log(`The provider did not revoke the token: it answered ${response.status}.`);
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      ctx.log(`The provider did not revoke the token: ${error.message}`);
    }
    return false;
  };

  return defineCommand({
    description:
      "Sign out: ask the provider to revoke the stored token when it supports revocation, then clear the stored sign-in and any pending flow.",
    effect: "write",
    input: z.object({}),
    output: Logout,
    env: ConfigDirEnv,
    uses: { server },
    errors: LOGOUT_ERRORS,
    plan: async (_input, ctx): Promise<Plan> => {
      const { revocationEndpoint } = ctx.server.metadata;
      const { folder, tokens, device, lockDamaged } = await storeOf(ctx).inspect();
      if (folder !== "folder") return { revoke: false, clear: folder === "other" };
      return {
        revoke: revocationEndpoint !== undefined && revocable(tokens, device) !== undefined,
        clear: stored(tokens) || stored(device) || lockDamaged,
      };
    },
    apply: async (_plan, ctx): Promise<Logout> => {
      const { revocationEndpoint } = ctx.server.metadata;
      const store = storeOf(ctx);
      const { folder, lockDamaged } = await store.inspect();
      if (folder === "absent") return { revoked: false, cleared: false };
      const movedAside = (path: string | null): void => {
        if (path !== null) ctx.log(`Moved ${path} aside: it was not a plain file.`);
      };
      // A folder entry that is not a folder, or a lock entry that is not a regular file, blocks every read and lock, so it goes first.
      for (const path of await store.repair()) movedAside(path);
      if (folder === "other") return { revoked: false, cleared: true };
      return store.locked(async (writer) => {
        const { tokens, device } = await store.inspect();
        const set = revocable(tokens, device);
        const revoked =
          set !== undefined && revocationEndpoint !== undefined
            ? await revoke(ctx, revocationEndpoint, set)
            : false;
        movedAside(await writer.clearTokens());
        movedAside(await writer.clearDevice());
        return { revoked, cleared: stored(tokens) || stored(device) || lockDamaged };
      });
    },
  });
}
