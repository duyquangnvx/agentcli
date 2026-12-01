const DEVICE_CODE_URL = "https://github.com/login/device/code";
const ACCESS_TOKEN_URL = "https://github.com/login/oauth/access_token";
export const VERIFICATION_URI = "https://github.com/login/device";
const API_URL = "https://api.github.com";
const USER_URL = `${API_URL}/user`;
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const REFRESH_GRANT = "refresh_token";

const urlOf = (input: string | URL | Request): string => {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
};

const formOf = (body: RequestInit["body"]): URLSearchParams => {
  if (body instanceof URLSearchParams || typeof body === "string") return new URLSearchParams(body);
  return new URLSearchParams();
};

/** GitHub's documented lifetimes, in seconds: a device code, a GitHub App user token and its refresh token. */
export const DEVICE_CODE_EXPIRES_S = 900;
const DEVICE_INTERVAL_S = 5;
export const ACCESS_TOKEN_EXPIRES_S = 28_800;
const REFRESH_TOKEN_EXPIRES_S = 15_897_600;
const SLOW_DOWN_S = 5;

export const OCTOCAT = { login: "octocat", id: 583231, name: "The Octocat" };

export const accessTokenOf = (n: number): string => `ghu_access${n}`;
export const refreshTokenOf = (n: number): string => `ghr_refresh${n}`;
/** A personal access token the Operator made at github.com, which the API takes as any user token. */
export const PERSONAL_ACCESS_TOKEN = "ghp_personal";
export const USER_CODE = "WDJB-MJHT";
export const DEVICE_CODE = "3584d83530557fdd1f46af8289938c8ef79f9dc5";

/** One scripted answer to a poll, which GitHub sends with 200. */
export type PollError = "authorization_pending" | "slow_down" | "access_denied" | "expired_token";

/** One scripted answer to `GET /user`: a status, the headers GitHub sends with it, and a body, JSON unless given. */
export interface UserAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

/** One scripted answer to an API call other than `GET /user`: a status, its headers and its body, empty unless given. */
export interface ApiAnswer {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

interface SentRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: Readonly<Record<string, string>>;
  readonly text: string | undefined;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const OK = 200;
const UNAUTHORIZED = 401;
const NOT_FOUND = 404;

/**
 * A fake of GitHub's device flow and `GET /user`, as GitHub documents them: every OAuth error comes with 200,
 * user tokens expire after 8 hours, and each refresh rotates both tokens. Tokens are numbered from 1 in the order issued.
 */
export function fakeGitHub() {
  const requests: SentRequest[] = [];
  const script: PollError[] = [];
  const valid = new Set<string>([PERSONAL_ACCESS_TOKEN]);
  // Each refresh token, by the access token issued with it, so a rotation drops both.
  const refreshable = new Map<string, string>();
  const userScript: UserAnswer[] = [];
  const apiScript: ApiAnswer[] = [];
  let interval = DEVICE_INTERVAL_S;
  let approved = false;
  let used = false;
  let issued = 0;

  const error = (code: string, extra: Record<string, unknown> = {}): Response =>
    json(OK, { error: code, error_description: "secret-description", ...extra });

  const issue = (): Response => {
    issued += 1;
    valid.add(accessTokenOf(issued));
    refreshable.set(refreshTokenOf(issued), accessTokenOf(issued));
    return json(OK, {
      access_token: accessTokenOf(issued),
      expires_in: ACCESS_TOKEN_EXPIRES_S,
      refresh_token: refreshTokenOf(issued),
      refresh_token_expires_in: REFRESH_TOKEN_EXPIRES_S,
      token_type: "bearer",
      scope: "",
    });
  };

  const poll = (body: Readonly<Record<string, string>>): Response => {
    const scripted = script.shift();
    if (scripted === "slow_down") interval += SLOW_DOWN_S;
    if (scripted !== undefined) {
      return error(scripted, scripted === "slow_down" ? { interval } : {});
    }
    if (body.device_code !== DEVICE_CODE) return error("incorrect_device_code");
    if (used) {
      interval += SLOW_DOWN_S;
      return error("slow_down", { interval });
    }
    if (!approved) return error("authorization_pending");
    used = true;
    return issue();
  };

  const refresh = (body: Readonly<Record<string, string>>): Response => {
    const sent = body.refresh_token ?? "";
    const access = refreshable.get(sent);
    if (access === undefined) {
      return error("incorrect_client_credentials", {
        error_description:
          "secret-description: The client_id and/or client_secret passed are incorrect.",
      });
    }
    refreshable.delete(sent);
    valid.delete(access);
    return issue();
  };

  const token = (body: Readonly<Record<string, string>>): Response => {
    if (body.grant_type === DEVICE_GRANT) return poll(body);
    if (body.grant_type === REFRESH_GRANT) return refresh(body);
    return error("unsupported_grant_type");
  };

  const device = (): Response =>
    json(OK, {
      device_code: DEVICE_CODE,
      user_code: USER_CODE,
      verification_uri: VERIFICATION_URI,
      expires_in: DEVICE_CODE_EXPIRES_S,
      interval,
    });

  const signedIn = (headers: Headers): boolean => {
    const bearer = headers.get("authorization")?.replace(/^Bearer /, "");
    return bearer !== undefined && valid.has(bearer);
  };

  const badCredentials = (): Response =>
    json(UNAUTHORIZED, {
      message: "Bad credentials",
      documentation_url: "https://docs.github.com/rest",
      status: "401",
    });

  const user = (headers: Headers): Response => {
    const scripted = userScript.shift();
    if (scripted !== undefined) {
      const { body = JSON.stringify({ message: "secret-message" }), ...init } = scripted;
      return new Response(body, init);
    }
    if (!signedIn(headers)) return badCredentials();
    return json(OK, { ...OCTOCAT, node_id: "MDQ6VXNlcjU4MzIzMQ==", type: "User" });
  };

  const api = (headers: Headers): Response => {
    if (!signedIn(headers)) return badCredentials();
    const scripted = apiScript.shift();
    if (scripted === undefined) return json(NOT_FOUND, { message: "Not Found" });
    const { body, ...init } = scripted;
    return new Response(body, init);
  };

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = urlOf(input);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = Object.fromEntries(formOf(init?.body));
    const text = typeof init?.body === "string" ? init.body : undefined;
    requests.push({ url, method, headers, body, text });
    if (url === USER_URL && method === "GET") return user(headers);
    if (url.startsWith(`${API_URL}/`)) return api(headers);
    if (method !== "POST") return new Response("not found", { status: NOT_FOUND });
    if (url === DEVICE_CODE_URL) return device();
    if (url === ACCESS_TOKEN_URL) return token(body);
    return new Response("not found", { status: NOT_FOUND });
  };

  return {
    fetch,
    requests,
    polls: () => requests.filter((r) => r.body.grant_type === DEVICE_GRANT),
    refreshes: () => requests.filter((r) => r.body.grant_type === REFRESH_GRANT),
    userCalls: () => requests.filter((r) => r.url === USER_URL),
    apiCalls: () => requests.filter((r) => r.url.startsWith(`${API_URL}/`) && r.url !== USER_URL),
    /** The Operator approves the code at github.com/login/device. */
    approve: () => {
      approved = true;
    },
    /** Answers the next polls with these errors, in order. */
    answerPolls: (...errors: PollError[]) => script.push(...errors),
    /** Answers the next `GET /user` calls with these, in order. */
    answerUser: (...answers: UserAnswer[]) => userScript.push(...answers),
    answerApi: (...answers: ApiAnswer[]) => apiScript.push(...answers),
    /** The API answers 401 to this access token from now on, as after the Operator revokes the App. */
    revoke: (accessToken: string) => valid.delete(accessToken),
  };
}
