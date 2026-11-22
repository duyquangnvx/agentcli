import {
  CliError,
  type Command,
  ConfigDirEnv,
  type Context,
  defineCommand,
} from "@duyquangnvx/agentcli";
import { z } from "zod";
import { AUTH_ERRORS, STORE_BUSY } from "./errors.ts";
import {
  clearDeviceFlow,
  clearTokenSet,
  inspectDeviceFlow,
  inspectTokenSet,
  lockDamaged,
  removeStoreFolderEntry,
  repairLock,
  type StoreFile,
  storeFolder,
  type TokenSet,
  withLock,
} from "./store.ts";
import { STORE_UNREADABLE, type StoreEnv, storeDir } from "./store-dir.ts";
import { form, post } from "./token-endpoint.ts";

const LOGOUT_ERRORS = {
  TOKEN_STORE_UNREADABLE: AUTH_ERRORS.TOKEN_STORE_UNREADABLE,
  TOKEN_STORE_BUSY: AUTH_ERRORS.TOKEN_STORE_BUSY,
} as const;
type LogoutErrors = typeof LOGOUT_ERRORS;

const OK = 200;

/** Where RFC 7009 revocation goes, when the provider has an endpoint for it. */
export interface Revocation {
  readonly clientId: string;
  readonly revocationEndpoint: string | undefined;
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
const revocable = (
  tokens: StoreFile<TokenSet>,
  device: StoreFile<unknown>,
): TokenSet | undefined =>
  tokens.kind === "found" && device.kind !== "damaged" ? tokens.value : undefined;

export function logoutCommand({ clientId, revocationEndpoint }: Revocation): Command {
  type Ctx = Context<LogoutErrors, StoreEnv>;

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
    errors: LOGOUT_ERRORS,
    plan: async (_input, ctx): Promise<Plan> => {
      const dir = storeDir(ctx.cli, ctx.env);
      const folder = await storeFolder(dir);
      if (folder !== "folder") return { revoke: false, clear: folder === "other" };
      const tokens = await inspectTokenSet(dir);
      const device = await inspectDeviceFlow(dir);
      return {
        revoke: revocationEndpoint !== undefined && revocable(tokens, device) !== undefined,
        clear: stored(tokens) || stored(device) || (await lockDamaged(dir)),
      };
    },
    apply: async (_plan, ctx): Promise<Logout> => {
      const dir = storeDir(ctx.cli, ctx.env);
      const folder = await storeFolder(dir);
      if (folder === "absent") return { revoked: false, cleared: false };
      // Nothing can be read or locked through it, so it is removed itself; its target is never touched.
      if (folder === "other") {
        await removeStoreFolderEntry(dir);
        return { revoked: false, cleared: true };
      }
      const unreadable = (): CliError =>
        ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, {
          hint: `Remove what is not a plain file in ${dir} by hand, then run logout again.`,
        });
      const movedAside = (path: string | null): void => {
        if (path !== null) ctx.log(`Moved ${path} aside: it was not a plain file.`);
      };
      const lock = {
        clock: ctx.clock,
        signal: ctx.signal,
        busy: () => ctx.fail("TOKEN_STORE_BUSY", STORE_BUSY),
        unreadable,
      };
      // A lock entry that is not a regular file is never held, and the lock cannot be taken past it.
      const lockWasDamaged = await lockDamaged(dir);
      for (const path of await repairLock(dir, unreadable)) movedAside(path);
      return withLock(dir, lock, async () => {
        const tokens = await inspectTokenSet(dir);
        const device = await inspectDeviceFlow(dir);
        const set = revocable(tokens, device);
        const revoked =
          set !== undefined && revocationEndpoint !== undefined
            ? await revoke(ctx, revocationEndpoint, set)
            : false;
        movedAside(await clearTokenSet(dir, unreadable));
        movedAside(await clearDeviceFlow(dir, unreadable));
        return { revoked, cleared: stored(tokens) || stored(device) || lockWasDamaged };
      });
    },
  });
}
