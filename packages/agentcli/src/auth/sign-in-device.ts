import { DEFAULT_WAIT_S } from "../index.ts";
import type { Account } from "./account.ts";
import {
  checkGrant,
  type DeviceGrant,
  type KernelPollAnswer,
  slowedDown,
  type TokenSet,
} from "./grant.ts";
import {
  finishSignIn,
  type Prompt,
  type SignedIn,
  type GrantSignIn,
  type SignInCall,
  type SignInStore,
  STORING_OUTLIVES_CANCEL,
} from "./sign-in-finish.ts";
import type { ServerWriter, StoredFlow } from "./store.ts";

const MS_PER_S = 1000;
/** ctx.fetch's own deadline; a poll gets less when the wait or the flow ends sooner. */
const POLL_TIMEOUT_MS = 30_000;

type Settled<F> = SignedIn | { readonly kind: "pending"; readonly flow: StoredFlow<F> };

const signedIn: SignedIn = { kind: "signed-in" };

interface Cancelled {
  readonly kind: "cancelled";
}
const CANCELLED: Cancelled = { kind: "cancelled" };
const isCancelled = (value: unknown): value is Cancelled => value === CANCELLED;

type FlowStanding<F> =
  | {
      readonly kind: "signed-in";
      readonly deviceHoldsFlow: boolean;
      readonly account?: Account | undefined;
    }
  | { readonly kind: "own"; readonly stored: StoredFlow<F> }
  | Cancelled;

type Step<F> = Settled<F> | { readonly kind: "polling"; readonly flow: StoredFlow<F> };

const promptOf = (flow: StoredFlow<unknown>): Prompt => ({
  userCode: flow.userCode,
  verificationUri: flow.verificationUri,
  ...(flow.verificationUriComplete === undefined
    ? {}
    : { verificationUriComplete: flow.verificationUriComplete }),
  expiresAt: new Date(flow.expiresAt).toISOString(),
});

/** Signing in with a Device Grant: `settle` starts a flow, or polls the one in `device.json` until the Operator answers at the provider. */
export function deviceSignIn<F, T>(
  call: SignInCall<F, T>,
  grant: DeviceGrant<F, T>,
  store: SignInStore<F, T>,
): GrantSignIn {
  type Flow = StoredFlow<F>;
  type Writer = ServerWriter<F, T>;
  const checkedGrant = checkGrant(grant, store.call, call.clock);
  const expired = (flow: Flow): boolean => call.clock.now() >= flow.expiresAt;
  const open = (flow: Flow): boolean => !expired(flow) && flow.signedInAs === undefined;

  const started = async (writer: Writer): Promise<Settled<F>> => {
    const flow = await checkedGrant.start();
    await writer.flows.writeDevice(flow);
    return { kind: "pending", flow };
  };

  /** Under the lock: the flow in device.json, unless it is expired or done; else a new one. */
  const flowNow = async (): Promise<Settled<F>> =>
    store.locked(async (writer) => {
      if (await store.isSignedIn()) return signedIn;
      const current = await store.flows.device();
      if (current !== null && open(current)) return { kind: "pending", flow: current };
      return started(writer);
    });

  /**
   * GitHub answers a device code another poller redeemed with `slow_down` on every poll, never `invalid_grant` (measured 2026-11-22).
   */
  const flowStanding = async (flow: Flow): Promise<FlowStanding<F>> => {
    const stored = await store.flows.device();
    const current = stored !== null && stored.id === flow.id ? stored : null;
    if (current?.signedInAs !== undefined) {
      return { kind: "signed-in", deviceHoldsFlow: false, account: current.signedInAs };
    }
    if (await store.isSignedIn()) return { kind: "signed-in", deviceHoldsFlow: current !== null };
    return current === null ? CANCELLED : { kind: "own", stored: current };
  };

  const finishAlreadySignedIn = async (
    writer: Writer,
    standing: Extract<FlowStanding<F>, { readonly kind: "signed-in" }>,
  ): Promise<SignedIn> => {
    if (standing.deviceHoldsFlow) await writer.flows.clearDevice();
    return { kind: "signed-in", account: standing.account };
  };

  const deny = async (flow: Flow): Promise<Settled<F>> => {
    const settled = await store.locked(async (writer): Promise<Settled<F> | null> => {
      const standing = await flowStanding(flow);
      if (standing.kind === "signed-in") return finishAlreadySignedIn(writer, standing);
      if (standing.kind === "own") await writer.flows.clearDevice();
      return null;
    });
    if (settled !== null) return settled;
    throw call.fail("LOGIN_DENIED", "The Operator denied the sign-in at the provider.", {
      hint: "Tell the Operator; run login again only if they want to sign in.",
    });
  };

  const unlessCancelled = <V>(judged: V | Cancelled): V => {
    if (!isCancelled(judged)) return judged;
    throw call.fail(
      "LOGIN_CANCELLED",
      "The pending sign-in was cleared or replaced while this call polled it.",
      { hint: "Run login again only if the Operator wants to sign in." },
    );
  };

  /** Stores the approved `set` while device.json still holds `flow`, keeping a set another call stored first; on a CLI with Accounts, device.json then records the Account, so another poller of the flow learns it. */
  const storeApproved = async (flow: Flow, set: TokenSet<T>): Promise<Settled<F>> =>
    unlessCancelled(
      await store.locked(async (writer) => {
        const standing = await flowStanding(flow);
        if (standing.kind === "signed-in") return finishAlreadySignedIn(writer, standing);
        if (standing.kind === "cancelled") return standing;
        let finished: SignedIn;
        try {
          finished = await finishSignIn(call.server, store.call, writer, set);
        } catch (error) {
          await writer.flows.clearDevice();
          throw error;
        }
        const { account } = finished;
        if (account === undefined) await writer.flows.clearDevice();
        else await writer.flows.writeDevice({ ...standing.stored, signedInAs: account });
        return finished;
      }, STORING_OUTLIVES_CANCEL),
    );

  const stillPending = async (flow: Flow): Promise<Step<F>> => {
    const polling: Step<F> = { kind: "polling", flow };
    const current = await store.flows.device();
    if (
      current?.id === flow.id &&
      current.signedInAs === undefined &&
      !(await store.mayHoldTokens())
    ) {
      return polling;
    }
    return unlessCancelled(
      await store.locked(async (writer): Promise<Step<F> | Cancelled> => {
        const standing = await flowStanding(flow);
        if (standing.kind === "signed-in") return finishAlreadySignedIn(writer, standing);
        return standing.kind === "own" ? polling : standing;
      }),
    );
  };

  /** Adds to the interval device.json holds for `flow`, so another poller's increase is kept and the next call polls at it too. */
  const slowDown = async (flow: Flow): Promise<Step<F>> =>
    unlessCancelled(
      await store.locked(async (writer): Promise<Step<F> | Cancelled> => {
        const standing = await flowStanding(flow);
        if (standing.kind === "signed-in") return finishAlreadySignedIn(writer, standing);
        if (standing.kind === "cancelled") return standing;
        const slower = slowedDown(standing.stored);
        await writer.flows.writeDevice(slower);
        return { kind: "polling", flow: { ...flow, interval: slower.interval } };
      }),
    );

  const restarted = async (flow: Flow): Promise<Settled<F>> =>
    unlessCancelled(
      await store.locked(async (writer): Promise<Settled<F> | Cancelled> => {
        const standing = await flowStanding(flow);
        if (standing.kind === "signed-in") return finishAlreadySignedIn(writer, standing);
        if (standing.kind === "own") return started(writer);
        const current = await store.flows.device();
        return current !== null && open(current) ? { kind: "pending", flow: current } : standing;
      }),
    );

  /** What one poll's answer leaves: a settled call, or the flow to keep polling. */
  const actOn = async (flow: Flow, answer: KernelPollAnswer<T>): Promise<Step<F>> => {
    // Only an approval is acted on after a cancel: the others can wait for the next call, while its device code is spent.
    if (call.signal.aborted && answer.kind !== "approved") return { kind: "polling", flow };
    switch (answer.kind) {
      case "pending":
        return stillPending(flow);
      case "slow-down":
        return slowDown(flow);
      case "approved":
        return storeApproved(flow, answer.set);
      case "denied":
        return deny(flow);
      case "expired":
        return restarted(flow);
    }
  };

  /** One poll's answer, given only until `end`; null when a cancel or `end` cut it short, which changed nothing the next call cannot pick up. */
  const pollOnce = async (flow: Flow, end: number): Promise<KernelPollAnswer<T> | null> => {
    const timeoutMs = Math.min(POLL_TIMEOUT_MS, Math.ceil(end - call.clock.now()));
    try {
      return await checkedGrant.poll(flow, timeoutMs);
    } catch (error) {
      if (call.signal.aborted || call.clock.now() >= end) return null;
      throw error;
    }
  };

  /** Waits one interval and polls once, unless the wait ends first. */
  const step = async (flow: Flow, end: number): Promise<Step<F>> => {
    await call.clock.sleep(Math.min(flow.interval * MS_PER_S, end - call.clock.now()), call.signal);
    if (call.signal.aborted || call.clock.now() >= end) return { kind: "polling", flow };
    const answer = await pollOnce(flow, end);
    return answer === null ? { kind: "polling", flow } : actOn(flow, answer);
  };

  /** Polls `flow` until a final answer, its expiry, the wait or a cancel, whichever comes first. */
  const poll = async (start: Flow): Promise<Settled<F>> => {
    const waitEnd = call.clock.now() + DEFAULT_WAIT_S * MS_PER_S;
    let flow = start;
    for (;;) {
      const end = Math.min(waitEnd, flow.expiresAt);
      if (call.signal.aborted) return { kind: "pending", flow };
      if (call.clock.now() >= end) {
        return expired(flow) ? restarted(flow) : { kind: "pending", flow };
      }
      const next = await step(flow, end);
      if (next.kind !== "polling") return next;
      flow = next.flow;
    }
  };

  const resumed = async (flow: Flow): Promise<Settled<F>> => {
    try {
      await checkedGrant.resume(flow);
    } catch (error) {
      if (call.signal.aborted) return { kind: "pending", flow };
      throw error;
    }
    return poll(flow);
  };

  return {
    planned: async () => {
      if (await store.isSignedIn()) return "signed-in";
      const flow = await store.flows.device();
      return flow === null || !open(flow) ? "start" : "poll";
    },
    settle: async (planned) => {
      if (await store.isSignedIn()) return signedIn;
      // A flow another call stored since `plan` comes back from under the lock at once, not after a poll.
      const flow = planned === "start" ? null : await store.flows.device();
      const settled = flow === null || !open(flow) ? await flowNow() : await resumed(flow);
      return settled.kind === "signed-in"
        ? settled
        : { kind: "pending", prompt: promptOf(settled.flow) };
    },
  };
}
