import { CliError } from "@duyquangnvx/agentcli";
import type { ProviderCall } from "@duyquangnvx/agentcli/auth";

import { formOf, urlOf } from "../fetch-input.ts";

export const ISSUER = "https://id.example.com/realms/acme";
export const RFC8414_URL =
  "https://id.example.com/.well-known/oauth-authorization-server/realms/acme";
export const OIDC_URL = "https://id.example.com/realms/acme/.well-known/openid-configuration";

/** What the issuer's RFC 8414 document names by default: a device and a browser sign-in, with the token endpoint on another origin, as Google's is. */
export const DOCUMENT = {
  issuer: ISSUER,
  authorization_endpoint: "https://id.example.com/realms/acme/authorize",
  device_authorization_endpoint: "https://id.example.com/realms/acme/device",
  token_endpoint: "https://tokens.example.net/token",
  revocation_endpoint: "https://tokens.example.net/revoke",
};

interface Sent {
  readonly url: string;
  readonly method: string;
  readonly body: Readonly<Record<string, string>>;
}

/** An answer the fake builds afresh on each request, since a cloned `Response` whose body is cancelled waits on the original's. */
export type Answer = () => Response;

/** What a metadata URL serves: a JSON body, answered 200, or an `Answer`. */
export type Published = Answer | Readonly<Record<string, unknown>>;

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const NOT_FOUND = 404;

/**
 * A fake authorization server that publishes its metadata at `documents`' URLs, and answers any other URL from `answers`, else with `otherwise`, 404 by default.
 * `fetch` goes in `cli.run`; `call` is a `ProviderCall` on that `fetch` whose errors carry their code, and `sent` records every request.
 */
export function fakeIssuer(
  documents: Readonly<Record<string, Published>> = { [RFC8414_URL]: DOCUMENT },
  answers: Readonly<Record<string, Answer>> = {},
  otherwise: typeof globalThis.fetch = async () => new Response("not found", { status: NOT_FOUND }),
) {
  const sent: Sent[] = [];
  const served: Record<string, Published> = { ...documents };
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = urlOf(input);
    sent.push({ url, method: init?.method ?? "GET", body: Object.fromEntries(formOf(init?.body)) });
    const document = served[url];
    if (typeof document === "function") return document();
    if (document !== undefined) return json(200, document);
    const answer = answers[url];
    if (answer === undefined) return otherwise(input, init);
    return answer();
  };
  const call: ProviderCall = {
    fetch,
    invalid: (problem) =>
      new CliError("AUTH_PROVIDER_INVALID", "invalid", {
        details: problem?.error,
        hint: problem?.hint,
      }),
    unavailable: () => new CliError("UNAVAILABLE", "unavailable"),
    unreadable: () => new CliError("TOKEN_STORE_UNREADABLE", "unreadable"),
  };
  return {
    fetch,
    call,
    sent,
    discoveries: () => sent.filter(({ url }) => url.includes("/.well-known/")),
    publish: (url: string, document: Published) => {
      served[url] = document;
    },
  };
}
