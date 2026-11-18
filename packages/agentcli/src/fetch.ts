import { BUG_HINT, type CliError, errnoOf, frameworkError } from "./errors.ts";

export type FetchInit = Omit<RequestInit, "signal"> & {
  /** The deadline for the whole exchange, body read included; a request body adds time to send it. */
  readonly timeoutMs?: number;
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
  /** Method, origin and path: never the query, which may carry a token. */
  readonly target: string;
}

function sentOf(input: string | URL, init: FetchInit | undefined): Sent {
  const method = (init?.method ?? "GET").toUpperCase();
  const url = new URL(input);
  return { method, target: `${method} ${url.origin}${url.pathname}` };
}

// undici rejects a network failure as a TypeError whose cause holds the socket error.
const isNetworkError = (error: unknown): error is TypeError =>
  error instanceof TypeError && error.cause !== undefined;

interface Failure {
  readonly cause?: unknown;
  readonly retryAt?: string | undefined;
}

const MS_PER_SECOND = 1000;

/** `Retry-After` as an ISO time; it holds either seconds from now or an HTTP date (RFC 9110 §10.2.3). */
function retryAtOf(response: Response): string | undefined {
  const value = response.headers.get("retry-after")?.trim();
  if (!value) return undefined;
  const at = /^\d+$/.test(value) ? Date.now() + Number(value) * MS_PER_SECOND : Date.parse(value);
  return Number.isNaN(at) ? undefined : new Date(at).toISOString();
}

function unavailable(target: string, why: string, { cause, retryAt }: Failure): CliError {
  return frameworkError("UNAVAILABLE", `${target} ${why}.`, {
    hint: retryAt ? `Re-run the same command after ${retryAt}.` : "Re-run the same command later.",
    ...(retryAt ? { details: { retryAt } } : {}),
    cause,
  });
}

/** What the server may or may not have applied: a re-run is only safe for an idempotent method. See docs/adr/0004-the-rerun-is-the-retry.md. */
function unanswered({ method, target }: Sent, why: string, failure: Failure): CliError {
  if (IDEMPOTENT.has(method)) return unavailable(target, why, failure);
  return frameworkError("UNANSWERED", `${target} ${why}.`, {
    hint: "The request may have taken effect; check before re-running, or it may be applied twice.",
    cause: failure.cause,
  });
}

/** Well under an agent harness's own timeout, so the command reports its failure before it is killed. */
const DEFAULT_TIMEOUT_MS = 30_000;

/** The body read under the deadline, so a stall while reading is classified like a stall before the headers. */
async function buffered(response: Response): Promise<Response> {
  const body = response.body ? await response.arrayBuffer() : null;
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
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

const uploadMs = (body: RequestInit["body"]): number =>
  Math.ceil((sizeOf(body) / MIN_UPLOAD_BYTES_PER_SECOND) * MS_PER_SECOND);

export function createFetch(send: typeof fetch): CtxFetch {
  return async (input, init = {}) => {
    const { timeoutMs: base = DEFAULT_TIMEOUT_MS, ...rest } = init;
    const timeoutMs = base + uploadMs(rest.body);
    const request = sentOf(input, rest);
    const signal = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await send(input, { ...rest, signal });
      if (response.status >= SERVER_ERROR) await response.body?.cancel();
      else response = await buffered(response);
    } catch (error) {
      if (signal.aborted && error === signal.reason) {
        throw unanswered(request, `did not answer within ${timeoutMs} ms`, { cause: error });
      }
      // undici's own message can quote the whole URL, credentials and query included.
      if (!isNetworkError(error)) {
        throw new Error(`${request.target} could not be sent.`, { cause: error });
      }
      const code = errnoOf(error.cause);
      if (code !== undefined && NOT_CONNECTED.has(code)) {
        throw unavailable(request.target, "could not connect", { cause: error });
      }
      throw unanswered(request, "lost its connection", { cause: error });
    }
    const why = `answered ${response.status}`;
    const retryAt = retryAtOf(response);
    if (REFUSED.has(response.status)) throw unavailable(request.target, why, { retryAt });
    if (response.status >= SERVER_ERROR) throw unanswered(request, why, { retryAt });
    return response;
  };
}

/** For `plan`, which must change nothing: a method that is not safe fails as a bug before it is sent. See docs/adr/0001-dry-run-via-plan-apply.md. */
export function readOnly(send: CtxFetch): CtxFetch {
  return async (input, init) => {
    const { method, target } = sentOf(input, init);
    if (!SAFE.has(method)) {
      throw frameworkError("UNSAFE_METHOD_IN_PLAN", `plan sent ${target}; plan may only read.`, {
        hint: `${BUG_HINT} The request belongs in apply.`,
      });
    }
    return send(input, init);
  };
}
