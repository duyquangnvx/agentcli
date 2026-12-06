import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { DEFAULT_WAIT_S } from "../index.ts";
import type { CliError } from "../internal/errors.ts";
import { listenerFailures } from "../internal/listener-failure.ts";
import type { Listening } from "../internal/loopback-host.ts";
import { messageOf } from "../internal/message.ts";
import { LOGIN_ERRORS } from "./errors.ts";
import {
  type Authorization,
  checkLoopback,
  type LoopbackGrant,
  type ResponseIssuer,
  type TokenSet,
} from "./grant.ts";
import type { LoopbackCall, LoopbackHost } from "./loopback-host.ts";
import { REGISTERED_ERRORS } from "./oauth-wire.ts";
import {
  finishSignIn,
  type SignedIn,
  type GrantSignIn,
  type SignInCall,
  type SignInStore,
  STORING_OUTLIVES_CANCEL,
} from "./sign-in-finish.ts";
import type { ListeningFlow, LoopbackFlow, LoopbackOutcome, ServerWriter } from "./store.ts";

export const LOOPBACK_FLOW_MS = 600_000;
export const LISTENER_STALE_MS = 15_000;
const HEARTBEAT_MS = 5000;
const OUTCOME_POLL_MS = 1000;
const FLOW_CHECK_MS = 1000;

const MS_PER_S = 1000;
const SECRET_BYTES = 32;
const LOOPBACK_HOST = "127.0.0.1";
const REDIRECT_PATH = "/";
const OK = 200;
const BAD_REQUEST = 400;
const NOT_FOUND = 404;
const CONFLICT = 409;
const GONE = 410;

const failures = listenerFailures(LOGIN_ERRORS, "LOGIN_LISTENER_FAILED");

/** A sign-in call with what a Loopback Grant adds: the host it runs the listener and the browser with, and whether this call is the listener. */
export type LoopbackSignInCall<F, T> = SignInCall<F, T> & {
  readonly loopback: LoopbackHost;
  readonly loopbackCall: LoopbackCall;
};

type LoopbackSettled = SignedIn | { readonly kind: "pending"; readonly flow: ListeningFlow };

const isListening = (flow: LoopbackFlow): flow is ListeningFlow =>
  flow.authorizationUrl !== undefined;

const escaped = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const answer = (response: ServerResponse, status: number, text: string): void => {
  response.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    connection: "close",
  });
  response.end(
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>Sign-in</title><p>${escaped(text)}</p></html>`,
  );
};

const pageOf = (outcome: LoopbackOutcome): string =>
  outcome.kind === "signed-in"
    ? `Signed in${outcome.account === undefined ? "" : ` as ${outcome.account.label}`}. You can close this tab.`
    : `The sign-in failed: ${outcome.message} You can close this tab.`;

const listenOn = (server: Server): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, LOOPBACK_HOST, () => {
      server.off("error", reject);
      const address: AddressInfo | string | null = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("The listener's socket has no port."));
        return;
      }
      resolve(address.port);
    });
  });

const closed = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });

type Redirect = (request: IncomingMessage, response: ServerResponse) => void;

const issuedBy = (expected: ResponseIssuer | undefined, iss: string | null): boolean => {
  if (expected === undefined) return true;
  return iss === null ? !expected.required : iss === expected.issuer;
};

/**
 * Signing in with a Loopback Grant: `settle` starts a listener, which the call runs again as, and waits for the outcome it records in `loopback.json`;
 * in the listener, whose call `planned` plans as `listen`, it waits for the browser's redirect and stores the Token Set.
 */
export function loopbackSignIn<F, T>(
  ctx: LoopbackSignInCall<F, T>,
  grant: LoopbackGrant<T>,
  store: SignInStore<F, T>,
): GrantSignIn {
  const expired = (flow: LoopbackFlow): boolean => ctx.clock.now() >= flow.expiresAt;
  const signedIn: SignedIn = { kind: "signed-in" };

  const cancelled = (): CliError =>
    ctx.fail(
      "LOGIN_CANCELLED",
      "The pending sign-in was cleared or replaced while this call waited on it.",
      { hint: "Run login again only if the Operator wants to sign in." },
    );

  const timedOut = (): CliError =>
    ctx.fail("AUTH_TIMEOUT", "The browser sign-in expired before the provider redirected back.", {
      hint: "The redirect must reach the machine running the CLI: run login again, and open its authorizationUrl in a browser on this machine.",
    });

  const listenerStopped = (): CliError =>
    ctx.fail(
      "LOGIN_LISTENER_FAILED",
      "The listener waiting for the browser's redirect stopped before the sign-in finished.",
      { hint: "Run login again: it starts a new listener." },
    );

  const stale = (flow: LoopbackFlow): boolean =>
    ctx.clock.now() - flow.heartbeatAt > LISTENER_STALE_MS;

  const concluded = async (
    writer: ServerWriter<F, T>,
    current: LoopbackFlow,
  ): Promise<LoopbackSettled> => {
    const { outcome } = current;
    if (outcome === undefined && !expired(current) && isListening(current) && !stale(current)) {
      return { kind: "pending", flow: current };
    }
    await writer.flows.clearLoopback();
    if (outcome?.kind === "signed-in") return { kind: "signed-in", account: outcome.account };
    if (outcome !== undefined) throw failures.decode(outcome);
    throw expired(current) ? timedOut() : listenerStopped();
  };

  const started = async (writer: ServerWriter<F, T>): Promise<ListeningFlow> => {
    const now = ctx.clock.now();
    const flow = { id: randomUUID(), expiresAt: now + LOOPBACK_FLOW_MS, heartbeatAt: now };
    await writer.flows.writeLoopback(flow);
    let listening: Listening;
    try {
      listening = await ctx.loopback.launch(flow.id);
    } catch (error) {
      await writer.flows.clearLoopback();
      throw ctx.fail(
        "LOGIN_LISTENER_FAILED",
        `The listener for the browser's redirect could not start: ${messageOf(error)}`,
        { cause: error },
      );
    }
    if (listening.kind === "failed") {
      await writer.flows.clearLoopback();
      throw failures.decode(listening);
    }
    const reported = {
      ...flow,
      authorizationUrl: listening.authorizationUrl,
      heartbeatAt: ctx.clock.now(),
    };
    await writer.flows.writeLoopback(reported);
    return reported;
  };

  type Found = LoopbackSettled | { readonly kind: "started"; readonly flow: ListeningFlow };

  const flowNow = (): Promise<Found> =>
    store.locked(async (writer): Promise<Found> => {
      if (await store.isSignedIn()) return signedIn;
      const current = await store.flows.loopback();
      if (current === null) return { kind: "started", flow: await started(writer) };
      return concluded(writer, current);
    });

  const rejudged = (flow: LoopbackFlow): Promise<LoopbackSettled> =>
    store.locked(async (writer) => {
      const current = await store.flows.loopback();
      if (current?.id === flow.id) return concluded(writer, current);
      if (await store.isSignedIn()) return signedIn;
      throw cancelled();
    });

  const opened = async (flow: ListeningFlow): Promise<void> => {
    if (!ctx.loopbackCall.interactive) return;
    try {
      await ctx.loopback.openBrowser(flow.authorizationUrl);
    } catch (error) {
      ctx.log(`Could not open a browser (${messageOf(error)}); open authorizationUrl yourself.`);
    }
  };

  const wait = async (flow: ListeningFlow): Promise<LoopbackSettled> => {
    const end = Math.min(ctx.clock.now() + DEFAULT_WAIT_S * MS_PER_S, flow.expiresAt);
    while (!ctx.signal.aborted && ctx.clock.now() < end) {
      await ctx.clock.sleep(Math.min(OUTCOME_POLL_MS, end - ctx.clock.now()), ctx.signal);
      const current = await store.flows.loopback();
      if (current?.id !== flow.id || current.outcome !== undefined || stale(current)) {
        const settled = await rejudged(flow);
        if (settled.kind === "signed-in") return settled;
      }
    }
    if (!ctx.signal.aborted && expired(flow)) return rejudged(flow);
    return { kind: "pending", flow };
  };

  const settled = async (): Promise<LoopbackSettled> => {
    if (await store.isSignedIn()) return signedIn;
    const found = await flowNow();
    switch (found.kind) {
      case "started":
        await opened(found.flow);
        return { kind: "pending", flow: found.flow };
      case "pending":
        return wait(found.flow);
      case "signed-in":
        return found;
    }
  };

  const recorded = async (
    id: string,
    work: (writer: ServerWriter<F, T>) => Promise<LoopbackOutcome>,
  ): Promise<LoopbackOutcome | null> =>
    store.locked(async (writer) => {
      const current = await store.flows.loopback();
      if (current?.id !== id || current.outcome !== undefined) return null;
      let outcome: LoopbackOutcome;
      try {
        outcome = await work(writer);
      } catch (error) {
        outcome = failures.encode(error);
      }
      await writer.flows.writeLoopback({ ...current, outcome });
      return outcome;
    }, STORING_OUTLIVES_CANCEL);

  const ownFlow = async (id: string): Promise<LoopbackFlow | null> => {
    const current = await store.flows.loopback();
    return current?.id === id && current.outcome === undefined ? current : null;
  };

  const finish = async (
    id: string,
    params: URLSearchParams,
    exchange: (code: string) => Promise<TokenSet<T>>,
  ): Promise<LoopbackOutcome | null> => {
    if ((await ownFlow(id)) === null) return null;
    const error = params.get("error");
    const code = params.get("code");
    let set: TokenSet<T>;
    try {
      if (error === "access_denied") {
        throw ctx.fail("LOGIN_DENIED", "The Operator denied the sign-in at the provider.", {
          hint: "Tell the Operator; run login again only if they want to sign in.",
        });
      }
      if (error !== null) throw store.call.invalid(REGISTERED_ERRORS.has(error) ? { error } : {});
      if (code === null || code === "") throw store.call.invalid();
      set = await exchange(code);
    } catch (failure) {
      const outcome = failures.encode(failure);
      return recorded(id, async () => outcome);
    }
    return recorded(id, (writer) => finishSignIn(ctx.server, store.call, writer, set));
  };

  const beat = (id: string): Promise<void> =>
    store.locked(async (writer) => {
      const own = await ownFlow(id);
      if (own !== null) await writer.flows.writeLoopback({ ...own, heartbeatAt: ctx.clock.now() });
    });

  const watched = async (id: string, stop: AbortSignal, handling: () => boolean): Promise<void> => {
    while (!stop.aborted) {
      const own = await ownFlow(id);
      const left = own === null ? 0 : own.expiresAt - ctx.clock.now();
      if (!handling() && left <= 0) return;
      if (own !== null && ctx.clock.now() - own.heartbeatAt >= HEARTBEAT_MS) await beat(id);
      await ctx.clock.sleep(left > 0 ? Math.min(FLOW_CHECK_MS, left) : FLOW_CHECK_MS, stop);
    }
  };

  const listen = async (id: string): Promise<LoopbackOutcome | null> => {
    const checked = checkLoopback(grant, store.call, ctx.clock);
    const state = randomBytes(SECRET_BYTES).toString("base64url");
    const codeVerifier = randomBytes(SECRET_BYTES).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
    const done = new AbortController();
    const stop = AbortSignal.any([done.signal, ctx.signal]);
    let settled: LoopbackOutcome | null = null;
    let handling = false;
    const server = createServer();
    const port = await listenOn(server);
    const redirectUri = `http://${LOOPBACK_HOST}:${port}`;
    const exchange = (code: string) => checked.exchange({ code, codeVerifier, redirectUri });
    let authorization: Authorization;
    try {
      authorization = await checked.authorization({ redirectUri, state, codeChallenge });
    } catch (error) {
      await closed(server);
      const failed = failures.encode(error);
      ctx.loopback.report(failed);
      return failed;
    }
    const onRequest: Redirect = (request, response) => {
      const url = new URL(request.url ?? REDIRECT_PATH, redirectUri);
      if (request.method !== "GET" || url.pathname !== REDIRECT_PATH || !url.search) {
        answer(response, NOT_FOUND, "Nothing is here.");
        return;
      }
      const params = url.searchParams;
      if (
        params.get("state") !== state ||
        !issuedBy(authorization.responseIssuer, params.get("iss"))
      ) {
        answer(
          response,
          BAD_REQUEST,
          "This page does not belong to the sign-in waiting here; open the latest link the CLI gave.",
        );
        return;
      }
      if (handling) {
        answer(response, CONFLICT, "This sign-in is already being finished.");
        return;
      }
      handling = true;
      void finish(id, url.searchParams, exchange).then(
        (outcome) => {
          settled = outcome;
          if (outcome === null) {
            answer(
              response,
              GONE,
              "This sign-in was replaced or cancelled; use the latest link the CLI gave.",
            );
          } else {
            answer(response, OK, pageOf(outcome));
          }
          done.abort();
        },
        (error: unknown) => {
          settled = failures.encode(error);
          answer(response, OK, pageOf(settled));
          done.abort();
        },
      );
    };
    server.on("request", onRequest);
    try {
      ctx.loopback.report({ kind: "listening", authorizationUrl: authorization.url });
      await watched(id, stop, () => handling);
      if (handling && !done.signal.aborted) {
        await new Promise((resolve) => done.signal.addEventListener("abort", resolve));
      }
    } finally {
      await closed(server);
    }
    return settled;
  };

  const listened = async (id: string): Promise<SignedIn> => {
    const outcome = await listen(id);
    if (outcome === null) {
      throw ctx.fail("LOGIN_CANCELLED", "The listener ended without a redirect that signed in.", {
        hint: "Run login again only if the Operator wants to sign in.",
      });
    }
    if (outcome.kind === "failed") throw failures.decode(outcome);
    return { kind: "signed-in", account: outcome.account };
  };

  return {
    planned: async () => {
      if (ctx.loopbackCall.listeningFor !== undefined) return "listen";
      if (await store.isSignedIn()) return "signed-in";
      return (await store.flows.loopback()) === null ? "start" : "poll";
    },
    settle: async (step) => {
      const { listeningFor } = ctx.loopbackCall;
      if (step === "listen" && listeningFor !== undefined) return listened(listeningFor);
      const result = await settled();
      return result.kind === "signed-in"
        ? result
        : {
            kind: "pending",
            prompt: {
              authorizationUrl: result.flow.authorizationUrl,
              expiresAt: new Date(result.flow.expiresAt).toISOString(),
            },
          };
    },
  };
}
