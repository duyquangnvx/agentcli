import { z } from "zod";

import {
  type CliError,
  type Command,
  type Context,
  DEFAULT_WAIT_S,
  defineCommand,
} from "../index.ts";
import { type PollAnswer, pollDeviceFlow, SLOW_DOWN_S, startDeviceFlow } from "./device-flow.ts";
import {
  AUTH_ERRORS,
  LOGIN_CANCELLED,
  LOGIN_DENIED,
  PROVIDER_INVALID,
  STORE_BUSY,
} from "./errors.ts";
import type { PickedServer, ServerResource } from "./server.ts";
import { STORE_UNREADABLE } from "./store-dir.ts";
import { type DeviceFlow, openStore, type StoreWriter, type TokenSet } from "./store.ts";
import type { ProviderCall } from "./token-endpoint.ts";

const MS_PER_S = 1000;
/** ctx.fetch's own deadline; a poll gets less when the wait or the flow ends sooner. */
const POLL_TIMEOUT_MS = 30_000;

const LOGIN_ERRORS = {
  TOKEN_STORE_UNREADABLE: AUTH_ERRORS.TOKEN_STORE_UNREADABLE,
  TOKEN_STORE_BUSY: AUTH_ERRORS.TOKEN_STORE_BUSY,
  AUTH_PROVIDER_INVALID: AUTH_ERRORS.AUTH_PROVIDER_INVALID,
  LOGIN_DENIED,
  LOGIN_CANCELLED,
} as const;
type LoginErrors = typeof LOGIN_ERRORS;

interface Plan {
  readonly step: "start" | "poll" | "signed-in";
}

const Login = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("pending"),
    userCode: z.string().describe("The code the Operator enters at verificationUri"),
    verificationUri: z.string().describe("Where the Operator signs in and enters userCode"),
    verificationUriComplete: z
      .string()
      .optional()
      .describe("verificationUri with userCode in it, when the provider sends one"),
    expiresAt: z.string().describe("When the code expires, as ISO 8601"),
    server: z.string().describe("The origin of the sign-in server this flow is with"),
    hint: z
      .string()
      .describe("How to run the next call: in the same environment, so it polls the same server"),
  }),
  z.object({ state: z.literal("signed-in") }),
]);
type Login = z.input<typeof Login>;

const SIGNED_IN = { state: "signed-in" } as const;

const pendingOf = (flow: DeviceFlow, server: string, hint: string): Login => ({
  state: "pending",
  server,
  hint,
  userCode: flow.userCode,
  verificationUri: flow.verificationUri,
  ...(flow.verificationUriComplete === undefined
    ? {}
    : { verificationUriComplete: flow.verificationUriComplete }),
  expiresAt: new Date(flow.expiresAt).toISOString(),
});

/** Where a call stands after acting under the lock: signed in, or waiting on this flow. */
type Settled =
  | { readonly kind: "signed-in" }
  | { readonly kind: "pending"; readonly flow: DeviceFlow };

const signedIn: Settled = { kind: "signed-in" };

interface Cancelled {
  readonly kind: "cancelled";
}
type FlowStanding =
  | { readonly kind: "signed-in"; readonly deviceHoldsFlow: boolean }
  | { readonly kind: "own"; readonly stored: DeviceFlow }
  | Cancelled;

const CANCELLED: Cancelled = { kind: "cancelled" };
const isCancelled = (value: unknown): value is Cancelled => value === CANCELLED;

/** Where a poll leaves a call: settled, or still polling this flow. */
type Step = Settled | { readonly kind: "polling"; readonly flow: DeviceFlow };

export interface LoginOptions {
  readonly clientId: string;
  readonly scope: string | undefined;
  readonly server: ServerResource;
  readonly serverVariables: readonly string[];
  /** Named in the hint of a store that cannot be read. */
  readonly logout: Command;
}

export function loginCommand({
  clientId,
  scope,
  server,
  serverVariables,
  logout,
}: LoginOptions): Command {
  const sameEnvironment =
    serverVariables.length === 0
      ? "Run next in the same environment as this call."
      : `Run next in the same environment as this call, with ${serverVariables.join(", ")} unchanged, so it polls this server; set ${serverVariables.length === 1 ? "it" : "them"} for the whole session rather than per command.`;
  type Ctx = Context<LoginErrors> & { readonly server: PickedServer };
  const signOut = { run: { command: logout, input: {} } };

  const store = (ctx: Ctx) => {
    const tokenStore = openStore(
      ctx.server.store,
      {
        unreadable: (): CliError => ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, signOut),
        busy: () => ctx.fail("TOKEN_STORE_BUSY", STORE_BUSY),
      },
      ctx,
    );
    const provider: ProviderCall = {
      fetch: ctx.fetch,
      clock: ctx.clock,
      invalid: (error, hint) =>
        ctx.fail("AUTH_PROVIDER_INVALID", PROVIDER_INVALID, {
          ...(error === undefined ? {} : { details: { error } }),
          ...(hint === undefined ? {} : { hint }),
        }),
    };
    const expired = (flow: DeviceFlow): boolean => ctx.clock.now() >= flow.expiresAt;
    const client = { clientId, scope, ...ctx.server.metadata };
    return { ...tokenStore, provider, expired, client };
  };
  type Store = ReturnType<typeof store>;

  const started = async (s: Store, writer: StoreWriter): Promise<Settled> => {
    const flow = await startDeviceFlow(s.provider, s.client);
    await writer.writeDevice(flow);
    return { kind: "pending", flow };
  };

  /** Under the lock: the flow in device.json, unless it is expired; else a new one. */
  const flowNow = async (s: Store): Promise<Settled> =>
    s.locked(async (writer) => {
      if ((await s.tokens()) !== null) return signedIn;
      const current = await s.device();
      if (current !== null && !s.expired(current)) return { kind: "pending", flow: current };
      return started(s, writer);
    });

  const deny = async (s: Store, ctx: Ctx, flow: DeviceFlow): Promise<Settled> => {
    const settled = await s.locked(async (writer): Promise<Settled | null> => {
      if ((await s.tokens()) !== null) return signedIn;
      if ((await s.device())?.deviceCode === flow.deviceCode) await writer.clearDevice();
      return null;
    });
    if (settled !== null) return settled;
    throw ctx.fail("LOGIN_DENIED", "The Operator denied the sign-in at the provider.", {
      hint: "Tell the Operator; run login again only if they want to sign in.",
    });
  };

  /**
   * GitHub answers a device code another poller redeemed with `slow_down` on every poll, never `invalid_grant` (measured 2026-11-22).
   */
  const flowStanding = async (s: Store, flow: DeviceFlow): Promise<FlowStanding> => {
    const stored = await s.device();
    const current = stored !== null && stored.deviceCode === flow.deviceCode ? stored : null;
    if ((await s.tokens()) !== null)
      return { kind: "signed-in", deviceHoldsFlow: current !== null };
    return current === null ? CANCELLED : { kind: "own", stored: current };
  };

  const finishAlreadySignedIn = async (
    writer: StoreWriter,
    deviceHoldsFlow: boolean,
  ): Promise<Settled> => {
    if (deviceHoldsFlow) await writer.clearDevice();
    return signedIn;
  };

  const unlessCancelled = <T>(ctx: Ctx, judged: T | Cancelled): T => {
    if (!isCancelled(judged)) return judged;
    throw ctx.fail(
      "LOGIN_CANCELLED",
      "The pending sign-in was cleared or replaced while this call polled it.",
      { hint: "Run login again only if the Operator wants to sign in." },
    );
  };

  /** Stores the approved `set` while device.json still holds `flow`, keeping a set another call stored first. */
  const storeApproved = async (
    s: Store,
    ctx: Ctx,
    flow: DeviceFlow,
    set: TokenSet,
  ): Promise<Settled> =>
    unlessCancelled(
      ctx,
      await s.locked(
        async (writer) => {
          const standing = await flowStanding(s, flow);
          if (standing.kind === "signed-in")
            return finishAlreadySignedIn(writer, standing.deviceHoldsFlow);
          if (standing.kind === "cancelled") return standing;
          await writer.writeTokens(set);
          await writer.clearDevice();
          return signedIn;
        },
        // A granted set dropped here costs the Operator a second approval, so storing it outlives a cancel.
        new AbortController().signal,
      ),
    );

  const stillPending = async (s: Store, ctx: Ctx, flow: DeviceFlow): Promise<Step> => {
    const polling: Step = { kind: "polling", flow };
    if ((await s.device())?.deviceCode === flow.deviceCode && !(await s.mayHoldTokens())) {
      return polling;
    }
    return unlessCancelled(
      ctx,
      await s.locked(async (writer): Promise<Step | Cancelled> => {
        const standing = await flowStanding(s, flow);
        if (standing.kind === "signed-in")
          return finishAlreadySignedIn(writer, standing.deviceHoldsFlow);
        return standing.kind === "own" ? polling : standing;
      }),
    );
  };

  /** Adds to the interval device.json holds for `flow`, so another poller's increase is kept and the next call polls at it too. */
  const slowDown = async (s: Store, ctx: Ctx, flow: DeviceFlow): Promise<Step> =>
    unlessCancelled(
      ctx,
      await s.locked(async (writer): Promise<Step | Cancelled> => {
        const standing = await flowStanding(s, flow);
        if (standing.kind === "signed-in")
          return finishAlreadySignedIn(writer, standing.deviceHoldsFlow);
        if (standing.kind === "cancelled") return standing;
        const slower = { ...standing.stored, interval: standing.stored.interval + SLOW_DOWN_S };
        await writer.writeDevice(slower);
        return { kind: "polling", flow: slower };
      }),
    );

  const restarted = async (s: Store, ctx: Ctx, flow: DeviceFlow): Promise<Settled> =>
    unlessCancelled(
      ctx,
      await s.locked(async (writer): Promise<Settled | Cancelled> => {
        const standing = await flowStanding(s, flow);
        if (standing.kind === "signed-in")
          return finishAlreadySignedIn(writer, standing.deviceHoldsFlow);
        if (standing.kind === "own") return started(s, writer);
        const current = await s.device();
        return current !== null && !s.expired(current)
          ? { kind: "pending", flow: current }
          : standing;
      }),
    );

  /** What one poll's answer leaves: a settled call, or the flow to keep polling. */
  const actOn = async (s: Store, ctx: Ctx, flow: DeviceFlow, answer: PollAnswer): Promise<Step> => {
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
    flow: DeviceFlow,
    end: number,
  ): Promise<PollAnswer | null> => {
    const timeoutMs = Math.min(POLL_TIMEOUT_MS, Math.ceil(end - ctx.clock.now()));
    try {
      return await pollDeviceFlow(s.provider, s.client, flow, timeoutMs);
    } catch (error) {
      if (ctx.signal.aborted || ctx.clock.now() >= end) return null;
      throw error;
    }
  };

  /** Waits one interval and polls once, unless the wait ends first. */
  const step = async (s: Store, ctx: Ctx, flow: DeviceFlow, end: number): Promise<Step> => {
    await ctx.clock.sleep(Math.min(flow.interval * MS_PER_S, end - ctx.clock.now()), ctx.signal);
    if (ctx.signal.aborted || ctx.clock.now() >= end) return { kind: "polling", flow };
    const answer = await pollOnce(s, ctx, flow, end);
    return answer === null ? { kind: "polling", flow } : actOn(s, ctx, flow, answer);
  };

  /** Polls `flow` until a final answer, its expiry, the wait or a cancel, whichever comes first. */
  const poll = async (s: Store, ctx: Ctx, start: DeviceFlow): Promise<Settled> => {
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

  return defineCommand({
    description:
      "Sign in through the provider's device flow: the first call returns a code for the Operator to enter, and the call its next names waits for their approval.",
    effect: "write",
    input: z.object({}),
    output: Login,
    uses: { server },
    errors: LOGIN_ERRORS,
    plan: async (_input, ctx): Promise<Plan> => {
      const s = store(ctx);
      if ((await s.tokens()) !== null) return { step: "signed-in" };
      const flow = await s.device();
      return { step: flow === null || s.expired(flow) ? "start" : "poll" };
    },
    apply: async ({ step }, ctx) => {
      const s = store(ctx);
      if ((await s.tokens()) !== null) return SIGNED_IN;
      // A flow another call stored since `plan` comes back from under the lock at once, not after a poll.
      const flow = step === "start" ? null : await s.device();
      const settled =
        flow === null || s.expired(flow) ? await flowNow(s) : await poll(s, ctx, flow);
      return settled.kind === "signed-in"
        ? SIGNED_IN
        : ctx.again(pendingOf(settled.flow, ctx.server.origin, sameEnvironment));
    },
  });
}
