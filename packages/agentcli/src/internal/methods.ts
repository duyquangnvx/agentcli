/** The methods that request no change on the server, as RFC 9110 §9.2.1 names them. */
export const SAFE: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS", "TRACE"]);

const IDEMPOTENT: ReadonlySet<string> = new Set([...SAFE, "PUT", "DELETE"]);

/** Whether `method` may be re-sent, as `ctx.fetch` decides it when the request does not say: the methods RFC 9110 §9.2.2 calls idempotent. */
export const idempotentOf = (method: string, idempotent?: boolean): boolean =>
  idempotent ?? IDEMPOTENT.has(method.toUpperCase());
