import type { Clock } from "@duyquangnvx/agentcli";

export const DEVICE_ENDPOINT = "https://id.example.com/device";
export const TOKEN_ENDPOINT = "https://id.example.com/token";
export const VERIFICATION_URI = "https://id.example.com/activate";
export const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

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
}

export interface SentRequest {
  readonly url: string;
  readonly method: string;
  readonly body: Readonly<Record<string, string>>;
  /** The fake clock's time when it was sent. */
  readonly at: number;
}

export const deviceCodeOf = (n: number): string => `secret-device-code-${n}`;
export const userCodeOf = (n: number): string => `USER-${n}`;
export const accessTokenOf = (n: number): string => `secret-access-${n}`;
export const refreshTokenOf = (n: number): string => `secret-refresh-${n}`;

const FORM = "application/x-www-form-urlencoded";

/** The form fields each endpoint requires (RFC 8628 §3.1 and §3.4). */
const REQUIRED: Readonly<Record<string, readonly string[]>> = {
  [DEVICE_ENDPOINT]: ["client_id"],
  [TOKEN_ENDPOINT]: ["grant_type", "device_code", "client_id"],
};

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const oauthError = (error: string): Response => json(400, { error });

const answerOf = (answer: PollAnswer): Response =>
  typeof answer === "string"
    ? oauthError(answer)
    : new Response(answer.body, { status: answer.status });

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
  } = options;
  const requests: SentRequest[] = [];
  const script: PollAnswer[] = [];
  const deviceScript: RawAnswer[] = [];
  const approved = new Set<string>();
  const used = new Set<string>();
  let flows = 0;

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
    });
  };

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
    requests.push({ url, method, body, at: clock.now() });
    const required = REQUIRED[url];
    if (required === undefined) return new Response("not found", { status: 404 });
    if (method !== "POST") return new Response("method not allowed", { status: 405 });
    const type = new Headers(init?.headers).get("content-type");
    if (type !== FORM || required.some((field) => !body[field])) {
      return oauthError("invalid_request");
    }
    if (url === TOKEN_ENDPOINT && body.grant_type !== DEVICE_GRANT) {
      return oauthError("unsupported_grant_type");
    }
    return url === DEVICE_ENDPOINT ? device() : token(body);
  };

  return {
    fetch,
    requests,
    polls: () => requests.filter((r) => r.url === TOKEN_ENDPOINT),
    deviceRequests: () => requests.filter((r) => r.url === DEVICE_ENDPOINT),
    /** The Operator approves flow n (default the latest). */
    approve: (n: number = flows) => approved.add(deviceCodeOf(n)),
    /** Answers the next polls with these, in order. */
    answerPolls: (...answers: PollAnswer[]) => script.push(...answers),
    /** Answers the next device requests with these, in order. */
    answerDevice: (...answers: RawAnswer[]) => deviceScript.push(...answers),
  };
}
