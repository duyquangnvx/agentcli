import agentcli from "../package.json" with { type: "json" };
import { BUG_HINT, type CliError, frameworkError } from "./errors.ts";
import type { CliInfo } from "./package.ts";
import { isProxyConfigError } from "./proxy.ts";

export type FetchInit = Omit<RequestInit, "signal"> & {
  /** The deadline for the whole exchange, body read included; a request body adds time to send it. */
  readonly timeoutMs?: number;
  readonly idempotent?: boolean;
};

export type CtxFetch = (input: string | URL, init?: FetchInit) => Promise<Response>;

// Codes undici reports when the connection never opened, so the server cannot have seen the request.
const NOT_CONNECTED = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "ERR_TLS_HANDSHAKE_TIMEOUT",
]);

// Node's codes for a server certificate that fails verification (https://nodejs.org/api/tls.html#x509-certificate-error-codes); the TLS handshake fails before the request is written.
const UNTRUSTED = new Set([
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_CRL",
  "UNABLE_TO_DECRYPT_CERT_SIGNATURE",
  "UNABLE_TO_DECRYPT_CRL_SIGNATURE",
  "UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY",
  "CERT_SIGNATURE_FAILURE",
  "CRL_SIGNATURE_FAILURE",
  "CERT_NOT_YET_VALID",
  "CERT_HAS_EXPIRED",
  "CRL_NOT_YET_VALID",
  "CRL_HAS_EXPIRED",
  "ERROR_IN_CERT_NOT_BEFORE_FIELD",
  "ERROR_IN_CERT_NOT_AFTER_FIELD",
  "ERROR_IN_CRL_LAST_UPDATE_FIELD",
  "ERROR_IN_CRL_NEXT_UPDATE_FIELD",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "CERT_CHAIN_TOO_LONG",
  "CERT_REVOKED",
  "INVALID_CA",
  "PATH_LENGTH_EXCEEDED",
  "INVALID_PURPOSE",
  "CERT_UNTRUSTED",
  "CERT_REJECTED",
  "HOSTNAME_MISMATCH",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

// RFC 9110 §9.2.1: these request no change on the server.
const SAFE = new Set(["GET", "HEAD", "OPTIONS", "TRACE"]);

// RFC 9110 §9.2.2: resending these leaves the server as one send would.
const IDEMPOTENT = new Set([...SAFE, "PUT", "DELETE"]);

// 429 and 503 say the server turned the request away, so it was not applied.
const REFUSED = new Set([429, 503]);
const SERVER_ERROR = 500;

interface Sent {
  readonly method: string;
  readonly idempotent: boolean;
  /** Method, origin and path: never the query, which may carry a token. */
  readonly target: string;
}

function sentOf(input: string | URL, init: RequestInit, idempotent?: boolean): Sent {
  const method = (init.method ?? "GET").toUpperCase();
  const url = new URL(input);
  return {
    method,
    idempotent: idempotent ?? IDEMPOTENT.has(method),
    target: `${method} ${url.origin}${url.pathname}`,
  };
}

// undici rejects a network failure as a TypeError whose cause holds the socket error.
const isNetworkError = (error: unknown): error is TypeError =>
  error instanceof TypeError && causeOf(error) !== undefined;

const MAX_CAUSE_DEPTH = 8;

type Read = { readonly kind: "value"; readonly value: unknown } | { readonly kind: "threw" };

function read(layer: object, key: "code" | "cause"): Read {
  try {
    return { kind: "value", value: key in layer ? Reflect.get(layer, key) : undefined };
    // oxlint-disable-next-line eslint/preserve-caught-error -- a getter threw, and its error may quote the URL, so it is dropped and the walk ends
  } catch {
    return { kind: "threw" };
  }
}

function causeOf(layer: object): unknown {
  const cause = read(layer, "cause");
  return cause.kind === "value" ? cause.value : undefined;
}

function codesAlongCauseChain(error: unknown): readonly string[] {
  const codes: string[] = [];
  const seen = new Set<object>();
  let current = error;
  while (
    typeof current === "object" &&
    current !== null &&
    !seen.has(current) &&
    seen.size < MAX_CAUSE_DEPTH
  ) {
    seen.add(current);
    const code = read(current, "code");
    if (code.kind === "threw") break;
    if (typeof code.value === "string") codes.push(code.value);
    const cause = read(current, "cause");
    if (cause.kind === "threw") break;
    current = cause.value;
  }
  return codes;
}

interface Failure {
  readonly cause?: unknown;
  readonly retryAt?: string | undefined;
}

const MS_PER_SECOND = 1000;

/** `Retry-After` as an ISO time; it holds either seconds from now or an HTTP date (RFC 9110 §10.2.3). */
function retryAtOf(response: Response): string | undefined {
  const value = response.headers.get("retry-after")?.trim();
  if (!value) return undefined;
  const at = new Date(
    /^\d+$/.test(value) ? Date.now() + Number(value) * MS_PER_SECOND : Date.parse(value),
  );
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

function unavailable(target: string, why: string, { cause, retryAt }: Failure): CliError {
  return frameworkError("UNAVAILABLE", `${target} ${why}.`, {
    hint: retryAt ? `Re-run the same command after ${retryAt}.` : "Re-run the same command later.",
    ...(retryAt ? { details: { retryAt } } : {}),
    cause,
  });
}

function notSecure(target: string, cause: unknown): CliError {
  return frameworkError(
    "CONNECTION_NOT_SECURE",
    `${target} failed: the connection could not be secured.`,
    {
      hint: "Re-running is safe but fails the same way until the server's certificate verifies; check the URL, or the CA certificates this machine trusts.",
      cause,
    },
  );
}

/** What the server may or may not have applied: a re-run is only safe for an idempotent request. See docs/adr/0004-the-rerun-is-the-retry.md. */
function unanswered({ idempotent, target }: Sent, why: string, failure: Failure): CliError {
  if (idempotent) return unavailable(target, why, failure);
  return frameworkError("UNANSWERED", `${target} ${why}.`, {
    hint: "The request may have taken effect; check before re-running, or it may be applied twice.",
    cause: failure.cause,
  });
}

/** Well under an agent harness's own timeout, so the command reports its failure before it is killed. */
const DEFAULT_TIMEOUT_MS = 30_000;

// Statuses whose Response must be built without a body (Fetch standard, "null body status").
const NULL_BODY = new Set([204, 205, 304]);

/** A Response over `body`, keeping what a constructed Response cannot set: its final `url`, `redirected` and `type`. */
function replaying(original: Response, body: ArrayBuffer): Response {
  const copy = new Response(NULL_BODY.has(original.status) ? null : body, {
    status: original.status,
    statusText: original.statusText,
    headers: original.headers,
  });
  Object.defineProperties(copy, {
    url: { value: original.url },
    redirected: { value: original.redirected },
    type: { value: original.type },
    clone: { value: () => replaying(original, body) },
  });
  return copy;
}

/** The body read under the deadline, so a stall while reading is classified like a stall before the headers. */
const buffered = async (response: Response): Promise<Response> =>
  replaying(response, await response.arrayBuffer());

/** The answer is judged from its status and headers alone, so a body that fails while it is dropped changes nothing. */
async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch((): undefined => undefined);
}

/** A slow uplink still sends a body in time; a size-based budget keeps `fetch` sending `Content-Length`, which a stream body would drop. */
const MIN_UPLOAD_BYTES_PER_SECOND = 256 * 1024;

function sizeOf(body: RequestInit["body"] | File): number {
  if (body instanceof Blob) return body.size;
  if (typeof body === "string") return Buffer.byteLength(body);
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return body.byteLength;
  if (body instanceof URLSearchParams) return Buffer.byteLength(body.toString());
  if (body instanceof FormData) {
    return [...body.values()].reduce((total, value) => total + sizeOf(value), 0);
  }
  return 0;
}

const isStream = (body: RequestInit["body"]): boolean =>
  body instanceof ReadableStream ||
  ((typeof body === "object" || typeof body === "function") &&
    body !== null &&
    Symbol.asyncIterator in body &&
    typeof body[Symbol.asyncIterator] === "function");

const uploadMs = (body: RequestInit["body"]): number =>
  Math.ceil((sizeOf(body) / MIN_UPLOAD_BYTES_PER_SECOND) * MS_PER_SECOND);

/** A thrown send or body read as the failure a caller can act on, judged by what may have reached the server. */
function failureOf(request: Sent, error: unknown, deadline: Deadline): Error {
  if (deadline.signal.aborted && error === deadline.signal.reason) {
    // A cancelled call leaves the request as a missed deadline does: sent, maybe applied.
    const why = deadline.cancelled.aborted
      ? "was cancelled before it answered"
      : `did not answer within ${deadline.timeoutMs} ms`;
    return unanswered(request, why, { cause: error });
  }
  if (isProxyConfigError(error)) return error;
  const codes = codesAlongCauseChain(error);
  if (codes.some((code) => UNTRUSTED.has(code))) return notSecure(request.target, error);
  // undici's own message can quote the whole URL, credentials and query included.
  if (!isNetworkError(error)) {
    return new Error(`${request.target} could not be sent.`, { cause: error });
  }
  if (codes.some((code) => NOT_CONNECTED.has(code))) {
    return unavailable(request.target, "could not connect", { cause: error });
  }
  return unanswered(request, "lost its connection", { cause: error });
}

/** The failure a status stands for, or nothing when the answer goes back to the command. */
function refusalOf(request: Sent, response: Response): CliError | undefined {
  const why = `answered ${response.status}`;
  const retryAt = retryAtOf(response);
  if (REFUSED.has(response.status)) return unavailable(request.target, why, { retryAt });
  if (response.status >= SERVER_ERROR) return unanswered(request, why, { retryAt });
  return undefined;
}

interface Deadline {
  /** Aborted by the deadline or the call's cancellation. */
  readonly signal: AbortSignal;
  readonly cancelled: AbortSignal;
  readonly timeoutMs: number;
}

const RFC9110_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

const userAgentOf = ({ name, version }: Pick<CliInfo, "name" | "version">): string => {
  const framework = `agentcli/${agentcli.version}`;
  return RFC9110_TOKEN.test(name) && RFC9110_TOKEN.test(version)
    ? `${name}/${version} ${framework}`
    : framework;
};

function withUserAgent(headers: RequestInit["headers"], userAgent: string): Headers {
  const merged = new Headers(headers);
  if (!merged.has("user-agent")) merged.set("user-agent", userAgent);
  return merged;
}

/** `fetch` under a deadline, cancelled with the call by `cancelled`, naming `cli` in its User-Agent unless the command sets one. */
export function createFetch(
  send: typeof fetch,
  cancelled: AbortSignal,
  cli: Pick<CliInfo, "name" | "version">,
): CtxFetch {
  const userAgent = userAgentOf(cli);
  return async (input, init = {}) => {
    const { timeoutMs: base = DEFAULT_TIMEOUT_MS, idempotent, ...rest } = init;
    const timeoutMs = base + uploadMs(rest.body);
    const request = sentOf(input, rest, idempotent);
    const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), cancelled]);
    const deadline: Deadline = { signal, cancelled, timeoutMs };
    // Following a redirect resends or replaces a write that may already be applied, and a stream body cannot be resent (Fetch standard, HTTP-redirect fetch), so the command decides.
    const redirect = request.idempotent && !isStream(rest.body) ? rest.redirect : "manual";
    let response: Response;
    try {
      const headers = withUserAgent(rest.headers, userAgent);
      response = await send(input, {
        ...rest,
        headers,
        ...(redirect ? { redirect } : {}),
        signal,
      });
    } catch (error) {
      throw failureOf(request, error, deadline);
    }
    const refusal = refusalOf(request, response);
    if (refusal) {
      await discard(response);
      throw refusal;
    }
    try {
      return await buffered(response);
    } catch (error) {
      throw failureOf(request, error, deadline);
    }
  };
}

/** For `plan`, which must change nothing: a method that is not safe fails as a bug before it is sent. See docs/adr/0001-dry-run-via-plan-apply.md. */
export function readOnly(send: CtxFetch): CtxFetch {
  return async (input, init = {}) => {
    const checked = { ...init };
    const { method, target } = sentOf(input, checked);
    if (!SAFE.has(method)) {
      throw frameworkError("UNSAFE_METHOD_IN_PLAN", `plan sent ${target}; plan may only read.`, {
        hint: `${BUG_HINT} The request belongs in apply.`,
      });
    }
    return send(input, checked);
  };
}
