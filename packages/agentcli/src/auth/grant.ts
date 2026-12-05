import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { CliError, CliErrorOptions, Clock, CtxFetch } from "../index.ts";
import { detailsOwning, unavailableError } from "../internal/errors.ts";
import { ServerUrl } from "../internal/server-url.ts";
import { PROVIDER_INVALID, PROVIDER_UNAVAILABLE } from "./errors.ts";
import { assertServerUrl } from "./server.ts";

const MS_PER_S = 1000;
const MAX_DATE_MS = 8_640_000_000_000_000;
export const BEARER_TOKEN: RegExp = /^[A-Za-z0-9\-._~+/]+=*$/;
const NQCHARS = String.raw`[\x21\x23-\x5B\x5D-\x7E]+`;
export const SCOPE_TOKEN: RegExp = new RegExp(`^${NQCHARS}$`);
export const SCOPE: RegExp = new RegExp(`^${NQCHARS}(?: ${NQCHARS})*$`);
const SLOW_DOWN_S = 5;

/** The provider's identifiers for a failure that hold no secret, such as its error code and trace id; the Device Grant decides what is safe. */
export type ProviderDetails = Readonly<Record<string, string | number | boolean>>;

/** What a Device Grant's `AUTH_PROVIDER_INVALID` may carry: `error` only when it holds no secret, such as a registered OAuth error code, a fixed `hint` when one fits, and `details`, which sit beside `error`. */
export interface ProviderProblem {
  readonly error?: string | undefined;
  readonly hint?: string | undefined;
  readonly details?: ProviderDetails | undefined;
}

/** What a Device Grant's `UNAVAILABLE` may carry: when to retry, if the provider said, and `details`, which sit beside `retryAt`. */
export interface ProviderUnavailable {
  readonly retryAt?: Date | undefined;
  readonly details?: ProviderDetails | undefined;
}

/** What a Grant calls the provider with: `ctx.fetch`, the `AUTH_PROVIDER_INVALID` error for an answer it cannot use, the `UNAVAILABLE` error, exit retryable, for a provider that turned the call away for now, such as for a rate limit, and the `TOKEN_STORE_UNREADABLE` error for its own data read back from the store that it cannot trust. */
export interface ProviderCall {
  readonly fetch: CtxFetch;
  readonly invalid: (problem?: ProviderProblem) => CliError;
  readonly unavailable: (problem?: ProviderUnavailable) => CliError;
  readonly unreadable: () => CliError;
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

/** Tokens the provider issued, with the access token's lifetime in seconds from now when it gave one, and the scope it granted (RFC 6749 §3.3) when it said, as it said it; an empty scope counts as none. */
export interface IssuedTokens<T> {
  readonly accessToken: string;
  readonly expiresIn?: number | undefined;
  readonly refreshToken?: string | undefined;
  readonly scope?: string | undefined;
  readonly data: T;
}

/** A sign-in as the store keeps it. `id` is unique to each set stored, `issuedAt` and `expiresAt` are in epoch milliseconds, and `afterRejection` says it came from a refresh after the API rejected its predecessor. */
export interface TokenSet<T> {
  readonly id: string;
  readonly accessToken: string;
  readonly expiresAt?: number | undefined;
  readonly issuedAt?: number | undefined;
  readonly refreshToken?: string | undefined;
  readonly scope?: string | undefined;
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
 * How one provider's device sign-in is spoken on the wire: `flowData` and `tokenData` validate the Device Grant's own data read back from the store. Each method's contract is in docs/reference/auth.md.
 * The Server, which names the store folder and is recorded in each file, is `issuer`, path included, for a Grant that discovers its endpoints from it, else `server`'s origin.
 */
export interface DeviceGrant<F, T> {
  readonly kind: "device";
  readonly server: string;
  readonly issuer?: string | undefined;
  readonly flowData: z.ZodType<F>;
  readonly tokenData: z.ZodType<T>;
  start(call: ProviderCall): Promise<StartedFlow<F>>;
  poll(call: ProviderCall, flow: DeviceFlow<F>, timeoutMs: number): Promise<PollAnswer<T>>;
  resume?(call: ProviderCall, flow: DeviceFlow<F>): Promise<void>;
  refresh?(call: ProviderCall, set: TokenSet<T>): Promise<RefreshAnswer<T>>;
  revocation?(set: TokenSet<T>): ((call: ProviderCall) => Promise<void>) | undefined;
}

/** What a Loopback Grant puts in the authorization URL: where the provider redirects to, the `state` it sends back, and the PKCE `S256` challenge (RFC 7636). */
export interface AuthorizationRequest {
  readonly redirectUri: string;
  readonly state: string;
  readonly codeChallenge: string;
}

/** The issuer a redirect names in `iss` (RFC 9207), which it must carry when `required`; a redirect naming another, or none when required, is refused as a wrong `state` is. */
export interface ResponseIssuer {
  readonly issuer: string;
  readonly required: boolean;
}

/** Where a Loopback Grant sends the browser, and, when it knows its issuer, the `iss` the redirect must name. */
export interface Authorization {
  readonly url: string;
  readonly responseIssuer?: ResponseIssuer | undefined;
}

/** What a Loopback Grant exchanges for tokens: the code the redirect brought, the PKCE verifier whose challenge the authorization URL sent, and the same redirect URI. */
export interface AuthorizationCode {
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
}

/**
 * How one provider's browser sign-in is spoken on the wire: `tokenData` validates the Loopback Grant's own data read back from the store. Each method's contract is in docs/reference/auth.md.
 * The Server is `issuer`, path included, for a Grant that discovers its endpoints from it, else `server`'s origin, as for a Device Grant.
 */
export interface LoopbackGrant<T> {
  readonly kind: "loopback";
  readonly server: string;
  readonly issuer?: string | undefined;
  readonly tokenData: z.ZodType<T>;
  authorization(call: ProviderCall, request: AuthorizationRequest): Promise<Authorization>;
  exchange(call: ProviderCall, code: AuthorizationCode): Promise<IssuedTokens<T>>;
  refresh?(call: ProviderCall, set: TokenSet<T>): Promise<RefreshAnswer<T>>;
  revocation?(set: TokenSet<T>): ((call: ProviderCall) => Promise<void>) | undefined;
}

/** How one provider's sign-in is spoken on the wire: a Device Grant or a Loopback Grant. */
export type Grant<F, T> = DeviceGrant<F, T> | LoopbackGrant<T>;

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
  scope: z.union([z.literal("").transform(() => undefined), z.string().regex(SCOPE)]).optional(),
});

export type KernelPollAnswer<T> =
  | Exclude<PollAnswer<T>, { readonly kind: "approved" }>
  | { readonly kind: "approved"; readonly set: TokenSet<T> };

type KernelRefreshAnswer<T> =
  | { readonly kind: "refreshed"; readonly set: TokenSet<T> }
  | { readonly kind: "invalid-grant" };

export type Refresh<T> = (afterRejection: boolean) => Promise<KernelRefreshAnswer<T>>;

export interface CheckedRefresh<T> {
  readonly refreshes: boolean;
  refresher(set: TokenSet<T>): Refresh<T> | undefined;
}

export interface CheckedGrant<F, T> extends CheckedRefresh<T> {
  start(): Promise<DeviceFlow<F>>;
  resume(flow: DeviceFlow<F>): Promise<void>;
  poll(flow: DeviceFlow<F>, timeoutMs: number): Promise<KernelPollAnswer<T>>;
}

export interface CheckedLoopback<T> extends CheckedRefresh<T> {
  authorization(request: AuthorizationRequest): Promise<Authorization>;
  exchange(code: AuthorizationCode): Promise<TokenSet<T>>;
}

export const providerCall = (
  fetch: CtxFetch,
  invalid: (message: string, options: CliErrorOptions) => CliError,
  unreadable: () => CliError,
): ProviderCall => ({
  fetch,
  unreadable,
  invalid: ({ error, hint, details } = {}) =>
    invalid(PROVIDER_INVALID, {
      ...detailsOwning(details, "error", error),
      ...(hint === undefined ? {} : { hint }),
    }),
  unavailable: ({ retryAt, details } = {}) =>
    unavailableError(PROVIDER_UNAVAILABLE, {
      ...(retryAt === undefined || Number.isNaN(retryAt.getTime())
        ? {}
        : { retryAt: retryAt.toISOString() }),
      details,
    }),
});

export const slowedDown = <F>(flow: DeviceFlow<F>): DeviceFlow<F> => ({
  ...flow,
  interval: flow.interval + SLOW_DOWN_S,
});

interface Checks<T> {
  readonly checked: <V>(schema: z.ZodType<V>, value: unknown) => V;
  readonly timeIn: (seconds: number) => number;
  readonly setOf: (tokens: IssuedTokens<T>) => TokenSet<T>;
  readonly refresh: CheckedRefresh<T>;
}

function checksOf<F, T>(grant: Grant<F, T>, call: ProviderCall, clock: Clock): Checks<T> {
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
    afterRejection = false,
    previous: Pick<TokenSet<T>, "refreshToken" | "scope"> = {},
  ): TokenSet<T> => {
    const issued = checked(Issued, tokens);
    const data = checked(grant.tokenData, tokens.data);
    const refreshToken = issued.refreshToken ?? previous.refreshToken;
    const scope = issued.scope ?? previous.scope;
    return {
      id: randomUUID(),
      accessToken: issued.accessToken,
      issuedAt: Math.round(clock.now()),
      ...(issued.expiresIn === undefined ? {} : { expiresAt: timeIn(issued.expiresIn) }),
      ...(refreshToken === undefined ? {} : { refreshToken }),
      ...(scope === undefined ? {} : { scope }),
      afterRejection,
      data,
    };
  };
  const refresh: CheckedRefresh<T> = {
    refreshes: grant.refresh !== undefined,
    refresher: (set) => {
      const { refreshToken } = set;
      const refreshOf = grant.refresh?.bind(grant);
      if (refreshOf === undefined || refreshToken === undefined) return undefined;
      return async (afterRejection) => {
        const answer = await refreshOf(call, set);
        return answer.kind === "refreshed"
          ? {
              kind: "refreshed",
              set: setOf(answer.tokens, afterRejection, set),
            }
          : answer;
      };
    },
  };
  return { checked, timeIn, setOf, refresh };
}

/** A Grant's refresh, its answers checked against the invariants no Grant may break. */
export const checkRefresh = <F, T>(
  grant: Grant<F, T>,
  call: ProviderCall,
  clock: Clock,
): CheckedRefresh<T> => checksOf(grant, call, clock).refresh;

export function checkGrant<F, T>(
  grant: DeviceGrant<F, T>,
  call: ProviderCall,
  clock: Clock,
): CheckedGrant<F, T> {
  const { checked, timeIn, setOf, refresh } = checksOf(grant, call, clock);
  return {
    ...refresh,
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
    resume: async (flow) => grant.resume?.(call, flow),
    poll: async (flow, timeoutMs) => {
      const answer = await grant.poll(call, flow, timeoutMs);
      return answer.kind === "approved" ? { kind: "approved", set: setOf(answer.tokens) } : answer;
    },
  };
}

export function checkLoopback<T>(
  grant: LoopbackGrant<T>,
  call: ProviderCall,
  clock: Clock,
): CheckedLoopback<T> {
  const { setOf, refresh } = checksOf(grant, call, clock);
  return {
    ...refresh,
    authorization: async (request) => {
      const authorization = await grant.authorization(call, request);
      assertServerUrl("The Loopback Grant's authorization URL", authorization.url);
      return authorization;
    },
    exchange: async (code) => setOf(await grant.exchange(call, code)),
  };
}
