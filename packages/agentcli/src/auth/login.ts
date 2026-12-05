import { z } from "zod";

import {
  type CliError,
  type CliErrorOptions,
  type Command,
  DEFAULT_WAIT_S,
  defineCommand,
} from "../index.ts";
import { agreeing } from "../internal/sentence.ts";
import type { Account } from "./account.ts";
import { signInOf } from "./auth.ts";
import { AUTH_ERRORS, LOGIN_ONLY_ERRORS, type LoginErrors, STORE_BUSY } from "./errors.ts";
import {
  checkGrant,
  type DeviceGrant,
  type KernelPollAnswer,
  type LoopbackGrant,
  providerCall,
  slowedDown,
  type TokenSet,
} from "./grant.ts";
import { loopbackCall, loopbackHost } from "./loopback-host.ts";
import { type LoopbackContext, loopbackLogin } from "./loopback-login.ts";
import { type ServerResource, type Where, whereFields, whereOf } from "./server-picked.ts";
import { identified, STORING_OUTLIVES_CANCEL, storedUncancelled } from "./sign-in.ts";
import { STORE_UNREADABLE, storeUnavailable } from "./store-dir.ts";
import {
  expiryOf,
  type ListeningFlow,
  openAccountStore,
  openStore,
  type StoredFlow,
  type StoreUnavailable,
  type StoreWriter,
} from "./store.ts";

const MS_PER_S = 1000;

const LOGIN_ERRORS: LoginErrors = {
  TOKEN_STORE_UNREADABLE: AUTH_ERRORS.TOKEN_STORE_UNREADABLE,
  TOKEN_STORE_BUSY: AUTH_ERRORS.TOKEN_STORE_BUSY,
  TOKEN_STORE_UNAVAILABLE: AUTH_ERRORS.TOKEN_STORE_UNAVAILABLE,
  AUTH_PROVIDER_INVALID: AUTH_ERRORS.AUTH_PROVIDER_INVALID,
  ...LOGIN_ONLY_ERRORS,
};
/** ctx.fetch's own deadline; a poll gets less when the wait or the flow ends sooner. */
const POLL_TIMEOUT_MS = 30_000;

interface Plan {
  readonly step: "start" | "poll" | "signed-in" | "listen";
}

const AccountOutput = z
  .object({
    key: z.string().describe("What --account names it by"),
    label: z.string().describe("What the provider calls it, for a person to read"),
  })
  .optional()
  .describe("The Account signed in as, on a CLI that signs in as several");

const Login = z.union([
  z.object({
    state: z.literal("pending"),
    userCode: z.string().describe("The code the Operator enters at verificationUri"),
    verificationUri: z.string().describe("Where the Operator signs in and enters userCode"),
    verificationUriComplete: z
      .string()
      .optional()
      .describe("verificationUri with userCode in it, when the provider sends one"),
    expiresAt: z.string().describe("When the code expires, as ISO 8601"),
    ...whereFields("The origin of the sign-in server this flow is with"),
    hint: z
      .string()
      .describe("How to run the next call: in the same environment, so it polls the same server"),
  }),
  z.object({
    state: z.literal("pending"),
    authorizationUrl: z
      .string()
      .describe(
        "Where the Operator signs in, in a browser on the machine running the CLI, which the provider redirects back to",
      ),
    expiresAt: z.string().describe("When the sign-in expires, as ISO 8601"),
    ...whereFields("The origin of the sign-in server this flow is with"),
    hint: z
      .string()
      .describe(
        "How to run the next call: in the same environment, so it waits on the same server",
      ),
  }),
  z.object({
    state: z.literal("signed-in"),
    ...whereFields("The origin of the sign-in server signed in to"),
    account: AccountOutput,
  }),
]);
type Login = z.input<typeof Login>;

const pendingOf = (flow: StoredFlow<unknown>, where: Where, hint: string): Login => ({
  state: "pending",
  ...where,
  hint,
  userCode: flow.userCode,
  verificationUri: flow.verificationUri,
  ...(flow.verificationUriComplete === undefined
    ? {}
    : { verificationUriComplete: flow.verificationUriComplete }),
  expiresAt: new Date(flow.expiresAt).toISOString(),
});

interface SignedIn {
  readonly kind: "signed-in";
  readonly account?: Account | undefined;
}

/** Where a call stands after acting under the lock: signed in, or waiting on this flow. */
type Settled<F> = SignedIn | { readonly kind: "pending"; readonly flow: StoredFlow<F> };

const signedIn: SignedIn = { kind: "signed-in" };

const signedInOutput = ({ account }: SignedIn, where: Where): Login =>
  account === undefined
    ? { state: "signed-in", ...where }
    : { state: "signed-in", ...where, account };

interface Cancelled {
  readonly kind: "cancelled";
}
type FlowStanding<F> =
  | {
      readonly kind: "signed-in";
      readonly deviceHoldsFlow: boolean;
      readonly account?: Account | undefined;
    }
  | { readonly kind: "own"; readonly stored: StoredFlow<F> }
  | Cancelled;

const CANCELLED: Cancelled = { kind: "cancelled" };
const isCancelled = (value: unknown): value is Cancelled => value === CANCELLED;

/** Where a poll leaves a call: settled, or still polling this flow. */
type Step<F> = Settled<F> | { readonly kind: "polling"; readonly flow: StoredFlow<F> };

export interface LoginOptions<F, T> {
  readonly server: ServerResource<F, T>;
  readonly serverVariables: readonly string[];
  /** Named in the hint of a store that cannot be read. */
  readonly logout: Command;
}

export function loginCommand<F, T>({
  server,
  serverVariables,
  logout,
}: LoginOptions<F, T>): Command {
  const sameEnvironment =
    serverVariables.length === 0
      ? "Run next in the same environment as this call."
      : `Run next in the same environment as this call, with ${serverVariables.join(", ")} unchanged, so it polls this server; set ${agreeing(serverVariables, "it", "them")} for the whole session rather than per command.`;
  type Ctx = LoopbackContext<F, T>;
  type Flow = StoredFlow<F>;
  type Writer = StoreWriter<F, T>;

  const baseStore = (ctx: Ctx) => {
    const { identify } = ctx.server;
    const busy = () => ctx.fail("TOKEN_STORE_BUSY", STORE_BUSY);
    const signOut = (key?: string): CliErrorOptions => ({
      hint: `Run: ${ctx.commandLine(logout, key === undefined ? {} : { account: key })}`,
    });
    const unavailable = (problem: StoreUnavailable, cause: unknown) =>
      storeUnavailable(
        (message, options) => ctx.fail("TOKEN_STORE_UNAVAILABLE", message, options),
        ctx.server.store,
        problem,
        cause,
      );
    const unreadable = (): CliError =>
      identify === undefined
        ? ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, signOut())
        : ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, {
            hint: `Remove what is not a plain file in ${ctx.server.store.dir} by hand, then run login again.`,
          });
    const tokenStore = openStore(ctx.server.store, { unreadable, busy, unavailable }, ctx);
    const call = providerCall(
      ctx.fetch,
      (message, options) => ctx.fail("AUTH_PROVIDER_INVALID", message, options),
      unreadable,
    );
    const expired = (flow: Flow): boolean => ctx.clock.now() >= flow.expiresAt;
    const open = (flow: Flow): boolean => !expired(flow) && flow.signedInAs === undefined;
    const storeSignedIn = async (): Promise<boolean> => {
      if (identify !== undefined) return false;
      const stored = await tokenStore.tokens();
      return stored !== null && signInOf(expiryOf(stored), ctx.clock.now()).kind === "signed-in";
    };
    const accountStore = (account: Account) =>
      openAccountStore(
        ctx.server.store,
        account,
        {
          unreadable: (): CliError =>
            ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, signOut(account.key)),
          busy,
          unavailable,
        },
        ctx,
      );
    return {
      ...tokenStore,
      call,
      identify,
      expired,
      open,
      isSignedIn: storeSignedIn,
      accountStore,
    };
  };
  const store = (ctx: Ctx, grant: DeviceGrant<F, T>) => {
    const base = baseStore(ctx);
    return { ...base, checkedGrant: checkGrant(grant, base.call, ctx.clock) };
  };
  type Store = ReturnType<typeof store>;

  const started = async (s: Store, writer: Writer): Promise<Settled<F>> => {
    const flow = await s.checkedGrant.start();
    await writer.writeDevice(flow);
    return { kind: "pending", flow };
  };

  /** Under the lock: the flow in device.json, unless it is expired or done; else a new one. */
  const flowNow = async (s: Store): Promise<Settled<F>> =>
    s.locked(async (writer) => {
      if (await s.isSignedIn()) return signedIn;
      const current = await s.device();
      if (current !== null && s.open(current)) return { kind: "pending", flow: current };
      return started(s, writer);
    });

  /**
   * GitHub answers a device code another poller redeemed with `slow_down` on every poll, never `invalid_grant` (measured 2026-11-22).
   */
  const flowStanding = async (s: Store, flow: Flow): Promise<FlowStanding<F>> => {
    const stored = await s.device();
    const current = stored !== null && stored.id === flow.id ? stored : null;
    if (current?.signedInAs !== undefined) {
      return { kind: "signed-in", deviceHoldsFlow: false, account: current.signedInAs };
    }
    if (await s.isSignedIn()) return { kind: "signed-in", deviceHoldsFlow: current !== null };
    return current === null ? CANCELLED : { kind: "own", stored: current };
  };

  const finishAlreadySignedIn = async (
    writer: Writer,
    standing: Extract<FlowStanding<F>, { readonly kind: "signed-in" }>,
  ): Promise<SignedIn> => {
    if (standing.deviceHoldsFlow) await writer.clearDevice();
    return { kind: "signed-in", account: standing.account };
  };

  const deny = async (s: Store, ctx: Ctx, flow: Flow): Promise<Settled<F>> => {
    const settled = await s.locked(async (writer): Promise<Settled<F> | null> => {
      const standing = await flowStanding(s, flow);
      if (standing.kind === "signed-in") return finishAlreadySignedIn(writer, standing);
      if (standing.kind === "own") await writer.clearDevice();
      return null;
    });
    if (settled !== null) return settled;
    throw ctx.fail("LOGIN_DENIED", "The Operator denied the sign-in at the provider.", {
      hint: "Tell the Operator; run login again only if they want to sign in.",
    });
  };

  const unlessCancelled = <V>(ctx: Ctx, judged: V | Cancelled): V => {
    if (!isCancelled(judged)) return judged;
    throw ctx.fail(
      "LOGIN_CANCELLED",
      "The pending sign-in was cleared or replaced while this call polled it.",
      { hint: "Run login again only if the Operator wants to sign in." },
    );
  };

  const orClearFlow = async <R>(writer: Writer, work: () => Promise<R>): Promise<R> => {
    try {
      return await work();
    } catch (error) {
      await writer.clearDevice();
      throw error;
    }
  };

  /** Stores the approved `set` while device.json still holds `flow`, keeping a set another call stored first. */
  const storeApproved = async (
    s: Store,
    ctx: Ctx,
    flow: Flow,
    set: TokenSet<T>,
  ): Promise<Settled<F>> =>
    unlessCancelled(
      ctx,
      await s.locked(async (writer) => {
        const standing = await flowStanding(s, flow);
        if (standing.kind === "signed-in") return finishAlreadySignedIn(writer, standing);
        if (standing.kind === "cancelled") return standing;
        const { identify } = s;
        if (identify === undefined) {
          await orClearFlow(writer, () => writer.writeTokens(set));
          await writer.clearDevice();
          return signedIn;
        }
        const account = await orClearFlow(writer, async () => {
          const identifiedAs = await identified(identify, set, s.call);
          await storedUncancelled(s.accountStore(identifiedAs), set);
          return identifiedAs;
        });
        await writer.writeDevice({ ...standing.stored, signedInAs: account });
        return { kind: "signed-in", account };
      }, STORING_OUTLIVES_CANCEL),
    );

  const stillPending = async (s: Store, ctx: Ctx, flow: Flow): Promise<Step<F>> => {
    const polling: Step<F> = { kind: "polling", flow };
    const current = await s.device();
    if (current?.id === flow.id && current.signedInAs === undefined && !(await s.mayHoldTokens())) {
      return polling;
    }
    return unlessCancelled(
      ctx,
      await s.locked(async (writer): Promise<Step<F> | Cancelled> => {
        const standing = await flowStanding(s, flow);
        if (standing.kind === "signed-in") return finishAlreadySignedIn(writer, standing);
        return standing.kind === "own" ? polling : standing;
      }),
    );
  };

  /** Adds to the interval device.json holds for `flow`, so another poller's increase is kept and the next call polls at it too. */
  const slowDown = async (s: Store, ctx: Ctx, flow: Flow): Promise<Step<F>> =>
    unlessCancelled(
      ctx,
      await s.locked(async (writer): Promise<Step<F> | Cancelled> => {
        const standing = await flowStanding(s, flow);
        if (standing.kind === "signed-in") return finishAlreadySignedIn(writer, standing);
        if (standing.kind === "cancelled") return standing;
        const slower = slowedDown(standing.stored);
        await writer.writeDevice(slower);
        return { kind: "polling", flow: { ...flow, interval: slower.interval } };
      }),
    );

  const restarted = async (s: Store, ctx: Ctx, flow: Flow): Promise<Settled<F>> =>
    unlessCancelled(
      ctx,
      await s.locked(async (writer): Promise<Settled<F> | Cancelled> => {
        const standing = await flowStanding(s, flow);
        if (standing.kind === "signed-in") return finishAlreadySignedIn(writer, standing);
        if (standing.kind === "own") return started(s, writer);
        const current = await s.device();
        return current !== null && s.open(current) ? { kind: "pending", flow: current } : standing;
      }),
    );

  /** What one poll's answer leaves: a settled call, or the flow to keep polling. */
  const actOn = async (
    s: Store,
    ctx: Ctx,
    flow: Flow,
    answer: KernelPollAnswer<T>,
  ): Promise<Step<F>> => {
    // Only an approval is acted on after a cancel: the others can wait for the next call, while its device code is spent.
    if (ctx.signal.aborted && answer.kind !== "approved") return { kind: "polling", flow };
    switch (answer.kind) {
      case "pending":
        return stillPending(s, ctx, flow);
      case "slow-down":
        return slowDown(s, ctx, flow);
      case "approved":
        return storeApproved(s, ctx, flow, answer.set);
      case "denied":
        return deny(s, ctx, flow);
      case "expired":
        return restarted(s, ctx, flow);
    }
  };

  /** One poll's answer, given only until `end`; null when a cancel or `end` cut it short, which changed nothing the next call cannot pick up. */
  const pollOnce = async (
    s: Store,
    ctx: Ctx,
    flow: Flow,
    end: number,
  ): Promise<KernelPollAnswer<T> | null> => {
    const timeoutMs = Math.min(POLL_TIMEOUT_MS, Math.ceil(end - ctx.clock.now()));
    try {
      return await s.checkedGrant.poll(flow, timeoutMs);
    } catch (error) {
      if (ctx.signal.aborted || ctx.clock.now() >= end) return null;
      throw error;
    }
  };

  /** Waits one interval and polls once, unless the wait ends first. */
  const step = async (s: Store, ctx: Ctx, flow: Flow, end: number): Promise<Step<F>> => {
    await ctx.clock.sleep(Math.min(flow.interval * MS_PER_S, end - ctx.clock.now()), ctx.signal);
    if (ctx.signal.aborted || ctx.clock.now() >= end) return { kind: "polling", flow };
    const answer = await pollOnce(s, ctx, flow, end);
    return answer === null ? { kind: "polling", flow } : actOn(s, ctx, flow, answer);
  };

  /** Polls `flow` until a final answer, its expiry, the wait or a cancel, whichever comes first. */
  const poll = async (s: Store, ctx: Ctx, start: Flow): Promise<Settled<F>> => {
    const waitEnd = ctx.clock.now() + DEFAULT_WAIT_S * MS_PER_S;
    let flow = start;
    for (;;) {
      const end = Math.min(waitEnd, flow.expiresAt);
      if (ctx.signal.aborted) return { kind: "pending", flow };
      if (ctx.clock.now() >= end) {
        return s.expired(flow) ? restarted(s, ctx, flow) : { kind: "pending", flow };
      }
      const next = await step(s, ctx, flow, end);
      if (next.kind !== "polling") return next;
      flow = next.flow;
    }
  };

  const resumed = async (s: Store, ctx: Ctx, flow: Flow): Promise<Settled<F>> => {
    try {
      await s.checkedGrant.resume(flow);
    } catch (error) {
      if (ctx.signal.aborted) return { kind: "pending", flow };
      throw error;
    }
    return poll(s, ctx, flow);
  };

  const loopbackOf = (ctx: Ctx, grant: LoopbackGrant<T>) =>
    loopbackLogin(ctx, grant, baseStore(ctx));

  const listened = async (ctx: Ctx, grant: LoopbackGrant<T>, id: string): Promise<Login> => {
    const outcome = await loopbackOf(ctx, grant).listen(id);
    if (outcome === null) {
      throw ctx.fail("LOGIN_CANCELLED", "The listener ended without a redirect that signed in.", {
        hint: "Run login again only if the Operator wants to sign in.",
      });
    }
    if (outcome.kind === "failed") throw ctx.fail("LOGIN_LISTENER_FAILED", outcome.message);
    return signedInOutput({ kind: "signed-in", account: outcome.account }, whereOf(ctx.server));
  };

  const loopbackPendingOf = (flow: ListeningFlow, where: Where): Login => ({
    state: "pending",
    authorizationUrl: flow.authorizationUrl,
    expiresAt: new Date(flow.expiresAt).toISOString(),
    ...where,
    hint: sameEnvironment,
  });

  return defineCommand({
    description:
      "Sign in at the provider: the first call returns where the Operator signs in, a code to enter or a URL to open in a browser, and the call its next names waits for them to finish.",
    effect: "write",
    input: z.object({}),
    output: Login,
    uses: { server, loopback: loopbackHost, loopbackCall },
    errors: LOGIN_ERRORS,
    plan: async (_input, ctx): Promise<Plan> => {
      const { grant } = ctx.server;
      if (grant.kind === "loopback") {
        if (ctx.loopbackCall.listeningFor !== undefined) return { step: "listen" };
        return { step: await loopbackOf(ctx, grant).planned() };
      }
      const s = store(ctx, grant);
      if (await s.isSignedIn()) return { step: "signed-in" };
      const flow = await s.device();
      return { step: flow === null || !s.open(flow) ? "start" : "poll" };
    },
    apply: async ({ step }, ctx) => {
      const { grant } = ctx.server;
      const where = whereOf(ctx.server);
      if (grant.kind === "loopback") {
        const { listeningFor } = ctx.loopbackCall;
        if (step === "listen" && listeningFor !== undefined) {
          return listened(ctx, grant, listeningFor);
        }
        const settled = await loopbackOf(ctx, grant).settle();
        return settled.kind === "signed-in"
          ? signedInOutput(settled, where)
          : ctx.again(loopbackPendingOf(settled.flow, where));
      }
      const s = store(ctx, grant);
      if (await s.isSignedIn()) return signedInOutput(signedIn, where);
      // A flow another call stored since `plan` comes back from under the lock at once, not after a poll.
      const flow = step === "start" ? null : await s.device();
      const settled =
        flow === null || !s.open(flow) ? await flowNow(s) : await resumed(s, ctx, flow);
      return settled.kind === "signed-in"
        ? signedInOutput(settled, where)
        : ctx.again(pendingOf(settled.flow, where, sameEnvironment));
    },
  });
}
