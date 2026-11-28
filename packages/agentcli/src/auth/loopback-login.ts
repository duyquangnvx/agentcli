import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { CliError, type Context, DEFAULT_WAIT_S } from "../index.ts";
import { frameworkError } from "../internal/errors.ts";
import { type Account, AccountSchema } from "./account.ts";
import type { LoginErrors } from "./errors.ts";
import { checkLoopback, type LoopbackGrant, type ProviderCall, type TokenSet } from "./grant.ts";
import type { LoopbackCall, LoopbackHost } from "./loopback-host.ts";
import { REGISTERED_ERRORS } from "./oauth-wire.ts";
import type { PickedServer } from "./server.ts";
import type { LoopbackFlow, LoopbackOutcome, StoreWriter, TokenStore } from "./store.ts";

/** How long a Loopback Grant's flow, and the listener waiting on it, lasts. */
export const LOOPBACK_FLOW_MS = 600_000;
const OUTCOME_POLL_MS = 1000;
const FLOW_CHECK_MS = 1000;

const MS_PER_S = 1000;
const STORING_OUTLIVES_CANCEL = new AbortController().signal;
const SECRET_BYTES = 32;
const LOOPBACK_HOST = "127.0.0.1";
const REDIRECT_PATH = "/";
const OK = 200;
const BAD_REQUEST = 400;
const NOT_FOUND = 404;
const CONFLICT = 409;
const GONE = 410;

const FRAMEWORK_CODES = ["UNAVAILABLE", "UNANSWERED", "CONNECTION_NOT_SECURE"] as const;
type RecordedFrameworkCode = (typeof FRAMEWORK_CODES)[number];
const isFrameworkCode = (code: string): code is RecordedFrameworkCode =>
  FRAMEWORK_CODES.some((each) => each === code);

/** The ctx of a `login` that signs in with a Loopback Grant. */
export type LoopbackContext<F, T> = Context<LoginErrors> & {
  readonly server: PickedServer<F, T>;
  readonly loopback: LoopbackHost;
  readonly loopbackCall: LoopbackCall;
};

/** The store as `login` reaches it: the server's folder, whether it holds a sign-in that makes `login` a no-op, and the store of an Account. */
export interface LoginStore<F, T> extends TokenStore<F, T> {
  readonly call: ProviderCall;
  isSignedIn(): Promise<boolean>;
  accountStore(account: Account): TokenStore<F, T>;
}

type LoopbackSettled =
  | { readonly kind: "signed-in"; readonly account?: Account | undefined }
  | { readonly kind: "pending"; readonly flow: LoopbackFlow };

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

const pageOf = (outcome: LoopbackOutcome): { readonly status: number; readonly text: string } =>
  outcome.kind === "signed-in"
    ? {
        status: OK,
        text: `Signed in${outcome.account === undefined ? "" : ` as ${outcome.account.label}`}. You can close this tab.`,
      }
    : { status: OK, text: `The sign-in failed: ${outcome.message} You can close this tab.` };

const detailsOf = (details: unknown): Readonly<Record<string, string | number | boolean>> => {
  if (typeof details !== "object" || details === null) return {};
  return Object.fromEntries(
    Object.entries(details).filter(
      (entry): entry is [string, string | number | boolean] =>
        typeof entry[1] === "string" ||
        typeof entry[1] === "number" ||
        typeof entry[1] === "boolean",
    ),
  );
};

const failedOf = (error: unknown): LoopbackOutcome => {
  if (!(error instanceof CliError)) {
    return {
      kind: "failed",
      code: "LOGIN_LISTENER_FAILED",
      message: `The listener failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const details = detailsOf(error.details);
  return {
    kind: "failed",
    code: error.code,
    message: error.message,
    ...(error.hint === undefined ? {} : { hint: error.hint }),
    ...(Object.keys(details).length === 0 ? {} : { details }),
  };
};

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

interface LoopbackLogin {
  planned(): Promise<"start" | "poll" | "signed-in">;
  settle(): Promise<LoopbackSettled>;
  listen(id: string): Promise<LoopbackOutcome | null>;
}

/** A Loopback Grant's `login`: `settle` acts for the call, and `listen` is what the listener it spawns runs. */
export function loopbackLogin<F, T>(
  ctx: LoopbackContext<F, T>,
  grant: LoopbackGrant<T>,
  store: LoginStore<F, T>,
): LoopbackLogin {
  const expired = (flow: LoopbackFlow): boolean => ctx.clock.now() >= flow.expiresAt;
  const signedIn = { kind: "signed-in" } as const;

  const failureOf = (outcome: Extract<LoopbackOutcome, { kind: "failed" }>): CliError => {
    const { code, message, hint, details } = outcome;
    const options = {
      ...(hint === undefined ? {} : { hint }),
      ...(details === undefined ? {} : { details }),
    };
    if (isFrameworkCode(code)) return frameworkError(code, message, options);
    const declared: (keyof LoginErrors)[] = [
      "TOKEN_STORE_UNREADABLE",
      "TOKEN_STORE_BUSY",
      "TOKEN_STORE_UNAVAILABLE",
      "AUTH_PROVIDER_INVALID",
      "LOGIN_DENIED",
    ];
    const known = declared.find((each) => each === code);
    return ctx.fail(known ?? "LOGIN_LISTENER_FAILED", message, options);
  };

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

  const report = async (flow: LoopbackFlow): Promise<LoopbackSettled> => {
    await store.locked(async (writer) => {
      const current = await store.loopback();
      if (current?.id === flow.id) await writer.clearLoopback();
    });
    const { outcome } = flow;
    if (outcome === undefined || outcome.kind === "signed-in") {
      return { kind: "signed-in", account: outcome?.account };
    }
    throw failureOf(outcome);
  };

  const launched = async (): Promise<LoopbackFlow> => {
    const id = randomUUID();
    try {
      const { authorizationUrl } = await ctx.loopback.launch(id);
      return { id, authorizationUrl, expiresAt: ctx.clock.now() + LOOPBACK_FLOW_MS };
    } catch (error) {
      throw ctx.fail(
        "LOGIN_LISTENER_FAILED",
        `The listener for the browser's redirect could not start: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  };

  type Found =
    | LoopbackSettled
    | { readonly kind: "started"; readonly flow: LoopbackFlow }
    | { readonly kind: "finished"; readonly flow: LoopbackFlow };

  const flowNow = (): Promise<Found> =>
    store.locked(async (writer): Promise<Found> => {
      if (await store.isSignedIn()) return signedIn;
      const current = await store.loopback();
      if (current === null) {
        const flow = await launched();
        await writer.writeLoopback(flow);
        return { kind: "started", flow };
      }
      if (current.outcome !== undefined) return { kind: "finished", flow: current };
      if (expired(current)) {
        await writer.clearLoopback();
        throw timedOut();
      }
      return { kind: "pending", flow: current };
    });

  const opened = async (flow: LoopbackFlow): Promise<void> => {
    if (!ctx.loopbackCall.interactive) return;
    try {
      await ctx.loopback.openBrowser(flow.authorizationUrl);
    } catch (error) {
      ctx.log(
        `Could not open a browser (${error instanceof Error ? error.message : String(error)}); open authorizationUrl yourself.`,
      );
    }
  };

  const ended = async (flow: LoopbackFlow): Promise<LoopbackSettled> => {
    const current = await store.loopback();
    if (current?.id === flow.id && current.outcome !== undefined) return report(current);
    await store.locked(async (writer) => {
      const current = await store.loopback();
      if (current?.id === flow.id && current.outcome === undefined) await writer.clearLoopback();
    });
    throw timedOut();
  };

  const wait = async (flow: LoopbackFlow): Promise<LoopbackSettled> => {
    const end = Math.min(ctx.clock.now() + DEFAULT_WAIT_S * MS_PER_S, flow.expiresAt);
    while (!ctx.signal.aborted && ctx.clock.now() < end) {
      await ctx.clock.sleep(Math.min(OUTCOME_POLL_MS, end - ctx.clock.now()), ctx.signal);
      const current = await store.loopback();
      if (current?.id !== flow.id) {
        if (await store.isSignedIn()) return signedIn;
        throw cancelled();
      }
      if (current.outcome !== undefined) return report(current);
    }
    if (!ctx.signal.aborted && expired(flow)) return ended(flow);
    return { kind: "pending", flow };
  };

  const planned = async (): Promise<"start" | "poll" | "signed-in"> => {
    if (await store.isSignedIn()) return "signed-in";
    const flow = await store.loopback();
    return flow === null ? "start" : "poll";
  };

  const settle = async (): Promise<LoopbackSettled> => {
    if (await store.isSignedIn()) return signedIn;
    const found = await flowNow();
    switch (found.kind) {
      case "started":
        await opened(found.flow);
        return { kind: "pending", flow: found.flow };
      case "finished":
        return report(found.flow);
      case "pending":
        return wait(found.flow);
      case "signed-in":
        return found;
    }
  };

  const identified = async (set: TokenSet<T>): Promise<Account> => {
    const { identify } = ctx.server;
    if (identify === undefined) throw new Error("identified() runs only with identify.");
    const parsed = AccountSchema.safeParse(await identify(set.accessToken, store.call));
    if (!parsed.success) throw store.call.invalid();
    return parsed.data;
  };

  const recorded = async (
    id: string,
    work: (writer: StoreWriter<F, T>) => Promise<LoopbackOutcome>,
  ): Promise<LoopbackOutcome | null> =>
    store.locked(async (writer) => {
      const current = await store.loopback();
      if (current?.id !== id || current.outcome !== undefined) return null;
      let outcome: LoopbackOutcome;
      try {
        outcome = await work(writer);
      } catch (error) {
        outcome = failedOf(error);
      }
      await writer.writeLoopback({ ...current, outcome });
      return outcome;
    }, STORING_OUTLIVES_CANCEL);

  const signIn = async (writer: StoreWriter<F, T>, set: TokenSet<T>): Promise<LoopbackOutcome> => {
    if (ctx.server.identify === undefined) {
      await writer.writeTokens(set);
      return { kind: "signed-in" };
    }
    const account = await identified(set);
    await store
      .accountStore(account)
      .locked(async (writer) => writer.writeTokens({ ...set, account }), STORING_OUTLIVES_CANCEL);
    return { kind: "signed-in", account };
  };

  const ownFlow = async (id: string): Promise<boolean> => {
    const current = await store.loopback();
    return current?.id === id && current.outcome === undefined;
  };

  const finish = async (
    id: string,
    params: URLSearchParams,
    exchange: (code: string) => Promise<TokenSet<T>>,
  ): Promise<LoopbackOutcome | null> => {
    if (!(await ownFlow(id))) return null;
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
      const outcome = failedOf(failure);
      return recorded(id, async () => outcome);
    }
    return recorded(id, (writer) => signIn(writer, set));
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
    const onRequest: Redirect = (request, response) => {
      const url = new URL(request.url ?? REDIRECT_PATH, redirectUri);
      if (request.method !== "GET" || url.pathname !== REDIRECT_PATH || !url.search) {
        answer(response, NOT_FOUND, "Nothing is here.");
        return;
      }
      if (url.searchParams.get("state") !== state) {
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
            const page = pageOf(outcome);
            answer(response, page.status, page.text);
          }
          done.abort();
        },
        (error: unknown) => {
          settled = failedOf(error);
          answer(response, OK, pageOf(settled).text);
          done.abort();
        },
      );
    };
    server.on("request", onRequest);
    try {
      ctx.loopback.report({
        authorizationUrl: checked.authorizationUrl({ redirectUri, state, codeChallenge }),
      });
      const endsAt = ctx.clock.now() + LOOPBACK_FLOW_MS;
      while (!stop.aborted && ctx.clock.now() < endsAt) {
        await ctx.clock.sleep(Math.min(FLOW_CHECK_MS, endsAt - ctx.clock.now()), stop);
        if (!stop.aborted && !handling && !(await ownFlow(id))) break;
      }
      if (handling && !done.signal.aborted) {
        await new Promise((resolve) => done.signal.addEventListener("abort", resolve));
      }
    } finally {
      await closed(server);
    }
    return settled;
  };

  return { planned, settle, listen };
}
