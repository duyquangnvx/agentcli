import { z } from "zod";

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "[::1]", "localhost"]);

export const isServerUrl = (url: string): boolean => {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname, username, password } = new URL(url);
  if (username !== "" || password !== "") return false;
  return protocol === "https:" || (protocol === "http:" && LOOPBACK_HOSTS.has(hostname));
};

/**
 * An absolute `https://` URL, or `http://` on a loopback host, with no user name or password: the only ones the device code, tokens and the Operator's sign-in page travel over.
 * The host is judged as the URL parser normalizes it, so `http://127.1` counts as `127.0.0.1` and `http://LOCALHOST` as `localhost`.
 */
export const ServerUrl: z.ZodType<string> = z.string().refine(isServerUrl);
