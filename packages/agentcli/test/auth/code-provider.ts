import { createHash } from "node:crypto";

import { formOf, urlOf } from "../fetch-input.ts";

export const AUTHORIZATION_ENDPOINT = "https://accounts.example.com/authorize";
export const CODE_TOKEN_ENDPOINT = "https://id.example.com/token";
export const CODE_REVOCATION_ENDPOINT = "https://id.example.com/revoke";
export const CLIENT_ID = "acme-desktop";
export const CLIENT_SECRET = "not-so-secret";

const codeOf = (n: number): string => `secret-code-${n}`;
export const codeAccessOf = (n: number): string => `secret-access-${n}`;
export const codeRefreshOf = (n: number): string => `secret-refresh-${n}`;

interface Authorization {
  readonly challenge: string;
  readonly redirectUri: string;
}

interface SentRequest {
  readonly url: string;
  readonly body: Readonly<Record<string, string>>;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const BAD_REQUEST = 400;
const OK = 200;

const challengeOf = (verifier: string): string =>
  createHash("sha256").update(verifier).digest("base64url");

/**
 * A fake RFC 6749 authorization server for an installed app with PKCE (RFC 7636), as `cli.run`'s `fetch`, and the Operator at its authorization page.
 * `consent` reads an authorization URL as the browser would open it and answers the URL the provider redirects to; the token endpoint redeems each code once, for its own verifier and redirect URI.
 */
export function fakeCodeProvider() {
  const requests: SentRequest[] = [];
  const authorizations = new Map<string, Authorization>();
  const redeemed = new Set<string>();
  const exchangeScript: Response[] = [];
  let granted = 0;

  const consent = (
    authorizationUrl: string,
    { deny, error }: { readonly deny?: boolean; readonly error?: string } = {},
  ): string => {
    const url = new URL(authorizationUrl);
    if (`${url.origin}${url.pathname}` !== AUTHORIZATION_ENDPOINT) {
      throw new Error(`Not this provider's authorization URL: ${url.origin}`);
    }
    const params = url.searchParams;
    const redirectUri = params.get("redirect_uri") ?? "";
    const state = params.get("state") ?? "";
    const redirect = new URL(redirectUri);
    const ok =
      params.get("response_type") === "code" &&
      params.get("client_id") === CLIENT_ID &&
      params.get("code_challenge_method") === "S256" &&
      (params.get("code_challenge") ?? "") !== "" &&
      redirect.protocol === "http:" &&
      redirect.hostname === "127.0.0.1";
    if (!ok) throw new Error(`An authorization request this provider refuses: ${url.search}`);
    if (deny === true || error !== undefined) {
      redirect.searchParams.set("error", error ?? "access_denied");
    } else {
      granted += 1;
      authorizations.set(codeOf(granted), {
        challenge: params.get("code_challenge") ?? "",
        redirectUri,
      });
      redirect.searchParams.set("code", codeOf(granted));
    }
    redirect.searchParams.set("state", state);
    return redirect.href;
  };

  const exchange = (body: Readonly<Record<string, string>>): Response => {
    const scripted = exchangeScript.shift();
    if (scripted !== undefined) return scripted;
    const code = body.code ?? "";
    const authorization = authorizations.get(code);
    if (body.client_id !== CLIENT_ID || body.client_secret !== CLIENT_SECRET) {
      return json(BAD_REQUEST, { error: "invalid_client" });
    }
    if (
      authorization === undefined ||
      redeemed.has(code) ||
      challengeOf(body.code_verifier ?? "") !== authorization.challenge ||
      body.redirect_uri !== authorization.redirectUri
    ) {
      return json(BAD_REQUEST, { error: "invalid_grant" });
    }
    redeemed.add(code);
    const n = Number(code.slice("secret-code-".length));
    return json(OK, {
      access_token: codeAccessOf(n),
      token_type: "Bearer",
      expires_in: 3600,
      refresh_token: codeRefreshOf(n),
    });
  };

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = urlOf(input);
    const body = Object.fromEntries(formOf(init?.body));
    requests.push({ url, body });
    if (url === CODE_TOKEN_ENDPOINT && body.grant_type === "authorization_code") {
      return exchange(body);
    }
    if (url === CODE_REVOCATION_ENDPOINT) return new Response(null, { status: OK });
    return new Response("not found", { status: 404 });
  };

  return {
    fetch,
    requests,
    consent,
    exchanges: () =>
      requests.filter(
        (r) => r.url === CODE_TOKEN_ENDPOINT && r.body.grant_type === "authorization_code",
      ),
    answerExchanges: (...answers: Response[]) => exchangeScript.push(...answers),
  };
}
