import type { Clock } from "../../src/index.ts";
import { formOf, urlOf } from "../fetch-input.ts";

export const DEVICE_ENDPOINT = "https://id.example.com/device";
export const TOKEN_ENDPOINT = "https://id.example.com/token";
const REVOCATION_ENDPOINT = "https://id.example.com/revoke";
export const VERIFICATION_URI = "https://id.example.com/activate";
export const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
export const REFRESH_GRANT = "refresh_token";
export const API_URL = "https://api.example.com/me";

/** What the fake server sends verbatim: for a non-JSON body, a 5xx or an error it has no rule for. */
export interface RawAnswer {
  readonly status: number;
  readonly body: string;
}

/** One scripted answer of the token endpoint to a device-code poll. */
export type PollAnswer =
  | "authorization_pending"
  | "slow_down"
  | "access_denied"
  | "expired_token"
  | "invalid_grant"
  | RawAnswer;

/** One scripted answer of the token endpoint to a refresh: an OAuth error, a raw answer, or the connection failing before it is sent or after the provider rotated the token. */
export type RefreshAnswer = "invalid_grant" | RawAnswer | "unreachable" | "lost";

/** One scripted answer of the revocation endpoint: a raw answer, or the connection failing before it is sent. */
export type RevocationAnswer = RawAnswer | "unreachable";

export interface ProviderOptions {
  /** `interval` in the device answer; absent when undefined. */
  readonly interval?: number | undefined;
  readonly expiresIn?: number;
  /** Whether the device answer carries `verification_uri_complete`. */
  readonly complete?: boolean;
  /** `expires_in` of a token answer; absent when null. */
  readonly tokenExpiresIn?: number | null;
  /** Whether a token answer carries `refresh_token`. */
  readonly refreshToken?: boolean;
  readonly scope?: string;
  /** Whether a refresh answer carries a new `refresh_token`, spending the one sent. */
  readonly rotate?: boolean;
  /** GitHub mode: OAuth errors come with 200 instead of 400, and `slow_down` carries the new `interval`, as GitHub sends them; a redeemed device code gets `slow_down` and a spent refresh token `incorrect_client_credentials`, as measured on 2026-11-22. */
  readonly github?: boolean;
}

interface SentRequest {
  readonly url: string;
  readonly method: string;
  readonly body: Readonly<Record<string, string>>;
  /** The bearer token in `Authorization`, if any. */
  readonly bearer?: string;
  /** The fake clock's time when it was sent. */
  readonly at: number;
}

export const deviceCodeOf = (n: number): string => `secret-device-code-${n}`;
export const userCodeOf = (n: number): string => `USER-${n}`;
export const accessTokenOf = (n: number): string => `secret-access-${n}`;
export const refreshTokenOf = (n: number): string => `secret-refresh-${n}`;
/** The tokens the kth refresh answers with. */
export const refreshedAccessOf = (k: number): string => `secret-access-r${k}`;
export const refreshedRefreshOf = (k: number): string => `secret-refresh-r${k}`;

const FORM = "application/x-www-form-urlencoded";

/** The form fields each request requires (RFC 8628 §3.1 and §3.4, RFC 6749 §6, RFC 7009 §2.1), by endpoint and, at the token endpoint, grant. */
const REQUIRED: Readonly<Record<string, readonly string[]>> = {
  [DEVICE_ENDPOINT]: ["client_id"],
  [REVOCATION_ENDPOINT]: ["token", "client_id"],
  [DEVICE_GRANT]: ["grant_type", "device_code", "client_id"],
  [REFRESH_GRANT]: ["grant_type", "refresh_token", "client_id"],
};

const UNAUTHORIZED = 401;

/** What undici rejects with when the connection fails with `code`. */
const networkError = (code: string): TypeError =>
  new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) });

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const BAD_REQUEST = 400;
const OK = 200;
const SLOW_DOWN_S = 5;
const DEFAULT_INTERVAL_S = 5;
export const FEW_POLLS_INTERVAL_S = 200;

/**
 * A fake RFC 8628 / RFC 6749 provider, as `cli.run`'s `fetch`. Each device request starts flow n (1, 2, ...).
 * A poll takes the next scripted answer; with none left, it answers by the flow's state: pending until `approve`,
 * then tokens once, then `invalid_grant`, as a used device code gets.
 */
export function fakeProvider(clock: Clock, options: ProviderOptions = {}) {
  const {
    interval,
    expiresIn = 900,
    complete = false,
    tokenExpiresIn = 3600,
    refreshToken = true,
    rotate = true,
    github = false,
  } = options;
  let scope = options.scope;
  const requests: SentRequest[] = [];
  const script: PollAnswer[] = [];
  const deviceScript: RawAnswer[] = [];
  const refreshScript: RefreshAnswer[] = [];
  const revocationScript: RevocationAnswer[] = [];
  const spentRefresh = new Set<string>();
  const revokedAccess = new Set<string>();
  let rejectingAll = false;
  let refreshes = 0;
  const approved = new Set<string>();
  const used = new Set<string>();
  let flows = 0;
  let pollInterval = interval ?? DEFAULT_INTERVAL_S;

  const oauthError = (error: string): Response => {
    if (!github) return json(BAD_REQUEST, { error });
    if (error === "slow_down") pollInterval += SLOW_DOWN_S;
    return json(OK, {
      error,
      error_description: "secret-description",
      ...(error === "slow_down" ? { interval: pollInterval } : {}),
    });
  };

  const answerOf = (answer: PollAnswer): Response =>
    typeof answer === "string"
      ? oauthError(answer)
      : new Response(answer.body, { status: answer.status });

  const device = (): Response => {
    const scripted = deviceScript.shift();
    if (scripted !== undefined) return answerOf(scripted);
    flows += 1;
    return json(200, {
      device_code: deviceCodeOf(flows),
      user_code: userCodeOf(flows),
      verification_uri: VERIFICATION_URI,
      ...(complete ? { verification_uri_complete: `${VERIFICATION_URI}?code=${flows}` } : {}),
      expires_in: expiresIn,
      ...(interval === undefined ? {} : { interval }),
    });
  };

  const token = (body: Readonly<Record<string, string>>): Response => {
    const scripted = script.shift();
    if (scripted !== undefined) return answerOf(scripted);
    const code = body.device_code ?? "";
    if (used.has(code) && github) return oauthError("slow_down");
    if (used.has(code) || !code.startsWith("secret-device-code-")) {
      return oauthError("invalid_grant");
    }
    if (!approved.has(code)) return oauthError("authorization_pending");
    used.add(code);
    const n = code.slice("secret-device-code-".length);
    return json(200, {
      access_token: `secret-access-${n}`,
      token_type: "Bearer",
      ...(tokenExpiresIn === null ? {} : { expires_in: tokenExpiresIn }),
      ...(refreshToken ? { refresh_token: `secret-refresh-${n}` } : {}),
      ...(scope === undefined ? {} : { scope }),
    });
  };

  const issueRefresh = (sent: string): Response => {
    refreshes += 1;
    if (rotate) spentRefresh.add(sent);
    return json(200, {
      access_token: refreshedAccessOf(refreshes),
      token_type: "Bearer",
      ...(tokenExpiresIn === null ? {} : { expires_in: tokenExpiresIn }),
      ...(rotate ? { refresh_token: refreshedRefreshOf(refreshes) } : {}),
    });
  };

  /** Any refresh token not spent by rotation is valid, as one a past sign-in stored. */
  const refresh = (body: Readonly<Record<string, string>>): Response => {
    const sent = body.refresh_token ?? "";
    const scripted = refreshScript.shift();
    if (scripted === "unreachable") throw networkError("ECONNREFUSED");
    if (scripted === "lost") {
      issueRefresh(sent);
      throw networkError("ECONNRESET");
    }
    if (scripted !== undefined) return answerOf(scripted);
    if (!spentRefresh.has(sent)) return issueRefresh(sent);
    return oauthError(github ? "incorrect_client_credentials" : "invalid_grant");
  };

  /** RFC 7009 §2.2: 200 for any token, valid or not; a revoked access token is refused by the API, and a revoked refresh token by a refresh, from then on. */
  const revocation = (body: Readonly<Record<string, string>>): Response => {
    const scripted = revocationScript.shift();
    if (scripted === "unreachable") throw networkError("ECONNREFUSED");
    if (scripted !== undefined) return answerOf(scripted);
    revokedAccess.add(body.token ?? "");
    spentRefresh.add(body.token ?? "");
    return new Response(null, { status: 200 });
  };

  const apiAnswer = (bearer: string | undefined): Response =>
    bearer === undefined || rejectingAll || revokedAccess.has(bearer)
      ? new Response(JSON.stringify({ error: "invalid_token" }), { status: UNAUTHORIZED })
      : json(200, { ok: true });

  /** The answer by endpoint and, at the token endpoint, grant. */
  const answerFor = (grant: string, body: Readonly<Record<string, string>>): Response => {
    switch (grant) {
      case DEVICE_ENDPOINT:
        return device();
      case REVOCATION_ENDPOINT:
        return revocation(body);
      case REFRESH_GRANT:
        return refresh(body);
      default:
        return token(body);
    }
  };

  const oauthAnswer = (
    url: string,
    method: string,
    headers: Headers,
    body: Readonly<Record<string, string>>,
  ): Response => {
    if (method !== "POST") return new Response("method not allowed", { status: 405 });
    const grant = url === TOKEN_ENDPOINT ? (body.grant_type ?? "") : url;
    const required = REQUIRED[grant];
    if (required === undefined) return oauthError("unsupported_grant_type");
    if (headers.get("content-type") !== FORM || required.some((field) => !body[field])) {
      return oauthError("invalid_request");
    }
    return answerFor(grant, body);
  };

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = urlOf(input);
    const method = init?.method ?? "GET";
    const params = [...formOf(init?.body)];
    const body = Object.fromEntries(params);
    const headers = new Headers(init?.headers);
    const bearer = headers.get("authorization")?.replace(/^Bearer /, "");
    requests.push({
      url,
      method,
      body,
      ...(bearer === undefined ? {} : { bearer }),
      at: clock.now(),
    });
    if (url === API_URL) return apiAnswer(bearer);
    if (![DEVICE_ENDPOINT, TOKEN_ENDPOINT, REVOCATION_ENDPOINT].includes(url)) {
      return new Response("not found", { status: 404 });
    }
    // RFC 6749 §3.1: a parameter sent more than once makes the request invalid.
    if (new Set(params.map(([name]) => name)).size !== params.length) {
      return oauthError("invalid_request");
    }
    return oauthAnswer(url, method, headers, body);
  };

  return {
    fetch,
    requests,
    polls: () =>
      requests.filter((r) => r.url === TOKEN_ENDPOINT && r.body.grant_type === DEVICE_GRANT),
    refreshes: () =>
      requests.filter((r) => r.url === TOKEN_ENDPOINT && r.body.grant_type === REFRESH_GRANT),
    apiCalls: () => requests.filter((r) => r.url === API_URL),
    deviceRequests: () => requests.filter((r) => r.url === DEVICE_ENDPOINT),
    revocations: () => requests.filter((r) => r.url === REVOCATION_ENDPOINT),
    /** The Operator approves flow n (default the latest). */
    approve: (n: number = flows) => approved.add(deviceCodeOf(n)),
    /** Answers the next polls with these, in order. */
    answerPolls: (...answers: PollAnswer[]) => script.push(...answers),
    /** Answers the next device requests with these, in order. */
    answerDevice: (...answers: RawAnswer[]) => deviceScript.push(...answers),
    /** Answers the next refreshes with these, in order. */
    answerRefreshes: (...answers: RefreshAnswer[]) => refreshScript.push(...answers),
    /** Answers the next revocations with these, in order. */
    answerRevocations: (...answers: RevocationAnswer[]) => revocationScript.push(...answers),
    /** The API answers 401 to this access token from now on. */
    revoke: (accessToken: string) => revokedAccess.add(accessToken),
    grantScope: (granted: string | undefined) => {
      scope = granted;
    },
    /** The API answers 401 to every token from now on. */
    rejectAll: () => {
      rejectingAll = true;
    },
  };
}
