import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { CliError, Clock, CtxFetch } from "../index.ts";
import { ServerUrl } from "./server.ts";

const MS_PER_S = 1000;
const MAX_DATE_MS = 8_640_000_000_000_000;
/** RFC 6750 §2.1 b64token: what an `Authorization: Bearer` header can carry. */
export const BEARER_TOKEN: RegExp = /^[A-Za-z0-9\-._~+/]+=*$/;
const SLOW_DOWN_S = 5;

/** What a Device Grant's error may carry: `error` only when it holds no secret, such as a registered OAuth error code, and a fixed `hint` when one fits. */
export interface ProviderProblem {
  readonly error?: string | undefined;
  readonly hint?: string | undefined;
}

/** What a Device Grant calls the provider with: `ctx.fetch`, and the `AUTH_PROVIDER_INVALID` error for an answer it cannot use. */
export interface ProviderCall {
  readonly fetch: CtxFetch;
  readonly invalid: (problem?: ProviderProblem) => CliError;
}

/** A flow the provider started, with its lifetime in seconds from now, how many seconds apart to poll, and the Device Grant's own data, such as the device code. */
export interface StartedFlow<F> {
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete?: string | undefined;
  readonly expiresIn: number;
  readonly interval: number;
  readonly data: F;
}

/** A pending flow as the store keeps it: `id` is unique to each flow started, and `expiresAt` is in epoch milliseconds. */
export interface DeviceFlow<F> {
  readonly id: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete?: string | undefined;
  readonly expiresAt: number;
  readonly interval: number;
  readonly data: F;
}

/** Tokens the provider issued, with the access token's lifetime in seconds from now when it gave one. */
export interface IssuedTokens<T> {
  readonly accessToken: string;
  readonly expiresIn?: number | undefined;
  readonly refreshToken?: string | undefined;
  readonly data: T;
}

/** A sign-in as the store keeps it. `id` is unique to each set stored, `issuedAt` and `expiresAt` are in epoch milliseconds, and `afterRejection` says it came from a refresh after the API rejected its predecessor. */
export interface TokenSet<T> {
  readonly id: string;
  readonly accessToken: string;
  readonly expiresAt?: number | undefined;
  readonly issuedAt?: number | undefined;
  readonly refreshToken?: string | undefined;
  readonly afterRejection: boolean;
  readonly data: T;
}

export type PollAnswer<T> =
  | { readonly kind: "pending" }
  | { readonly kind: "slow-down" }
  | { readonly kind: "denied" }
  | { readonly kind: "expired" }
  | { readonly kind: "approved"; readonly tokens: IssuedTokens<T> };

/** What a refresh answered: new tokens, or a refresh token the provider no longer takes. */
export type RefreshAnswer<T> =
  | { readonly kind: "refreshed"; readonly tokens: IssuedTokens<T> }
  | { readonly kind: "invalid-grant" };

/**
 * How one provider's device sign-in is spoken on the wire. `server` is the URL whose origin names the store folder and is recorded in each store file; `flowData` and `tokenData` validate the Device Grant's own data when the store reads it back.
 * `poll` is given at most `timeoutMs` to answer. Without `refresh`, a token is used until it expires; `revocation` returns how to revoke `set`, or undefined when it cannot be.
 */
export interface DeviceGrant<F, T> {
  readonly server: string;
  readonly flowData: z.ZodType<F>;
  readonly tokenData: z.ZodType<T>;
  start(call: ProviderCall): Promise<StartedFlow<F>>;
  poll(call: ProviderCall, flow: DeviceFlow<F>, timeoutMs: number): Promise<PollAnswer<T>>;
  refresh?(call: ProviderCall, set: TokenSet<T>): Promise<RefreshAnswer<T>>;
  revocation?(set: TokenSet<T>): ((call: ProviderCall) => Promise<void>) | undefined;
}

export const EpochMs: z.ZodNumber = z.number().int().min(-MAX_DATE_MS).max(MAX_DATE_MS);

const Started = z.object({
  userCode: z.string().min(1),
  verificationUri: ServerUrl,
  verificationUriComplete: ServerUrl.optional(),
  expiresIn: z.number().positive(),
  interval: z.number().positive(),
});

const Issued = z.object({
  accessToken: z.string().regex(BEARER_TOKEN),
  expiresIn: z.number().positive().optional(),
  refreshToken: z.string().min(1).optional(),
});

/** What the kernel answers for a poll: a Device Grant's answer, an approval turned into the Token Set to store. */
export type KernelPollAnswer<T> =
  | Exclude<PollAnswer<T>, { readonly kind: "approved" }>
  | { readonly kind: "approved"; readonly set: TokenSet<T> };

/** The kernel's side of a Device Grant: checks each answer against the invariants every Device Grant keeps, and turns lifetimes into times with `clock`. */
export interface GrantCall<F, T> {
  start(): Promise<DeviceFlow<F>>;
  poll(flow: DeviceFlow<F>, timeoutMs: number): Promise<KernelPollAnswer<T>>;
  refreshes(set: TokenSet<T>): boolean;
  refresh(
    set: TokenSet<T>,
    afterRejection: boolean,
  ): Promise<
    { readonly kind: "refreshed"; readonly set: TokenSet<T> } | { readonly kind: "invalid-grant" }
  >;
}

export const slowedDown = <F>(flow: DeviceFlow<F>): DeviceFlow<F> => ({
  ...flow,
  interval: flow.interval + SLOW_DOWN_S,
});

export function grantCall<F, T>(
  grant: DeviceGrant<F, T>,
  call: ProviderCall,
  clock: Clock,
): GrantCall<F, T> {
  const timeIn = (seconds: number): number => {
    const at = Math.round(clock.now() + seconds * MS_PER_S);
    if (!Number.isFinite(at) || Math.abs(at) > MAX_DATE_MS) throw call.invalid();
    return at;
  };
  const checked = <V>(schema: z.ZodType<V>, value: unknown): V => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw call.invalid();
    return parsed.data;
  };
  const setOf = (
    tokens: IssuedTokens<T>,
    afterRejection: boolean,
    previousRefreshToken?: string,
  ): TokenSet<T> => {
    const issued = checked(Issued, tokens);
    const data = checked(grant.tokenData, tokens.data);
    const refreshToken = issued.refreshToken ?? previousRefreshToken;
    return {
      id: randomUUID(),
      accessToken: issued.accessToken,
      issuedAt: Math.round(clock.now()),
      ...(issued.expiresIn === undefined ? {} : { expiresAt: timeIn(issued.expiresIn) }),
      ...(refreshToken === undefined ? {} : { refreshToken }),
      afterRejection,
      data,
    };
  };
  return {
    start: async () => {
      const started = await grant.start(call);
      const flow = checked(Started, started);
      return {
        id: randomUUID(),
        userCode: flow.userCode,
        verificationUri: flow.verificationUri,
        ...(flow.verificationUriComplete === undefined
          ? {}
          : { verificationUriComplete: flow.verificationUriComplete }),
        expiresAt: timeIn(flow.expiresIn),
        interval: flow.interval,
        data: checked(grant.flowData, started.data),
      };
    },
    poll: async (flow, timeoutMs) => {
      const answer = await grant.poll(call, flow, timeoutMs);
      return answer.kind === "approved"
        ? { kind: "approved", set: setOf(answer.tokens, false) }
        : answer;
    },
    refreshes: (set) => grant.refresh !== undefined && set.refreshToken !== undefined,
    refresh: async (set, afterRejection) => {
      if (grant.refresh === undefined) return { kind: "invalid-grant" };
      const answer = await grant.refresh(call, set);
      return answer.kind === "refreshed"
        ? { kind: "refreshed", set: setOf(answer.tokens, afterRejection, set.refreshToken) }
        : answer;
    },
  };
}
