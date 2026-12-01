import { z } from "zod";

interface Base {
  readonly origin: string;
  readonly prefix: string;
}

const TRAILING_SLASH = /\/$/;

export const baseOf = (baseUrl: string): Base => {
  const { origin, pathname } = new URL(baseUrl);
  return { origin, prefix: pathname.replace(TRAILING_SLASH, "") };
};

export const apiUrlOf = ({ origin, prefix }: Base): string => `${origin}${prefix}`;

export const resolvedOn = (path: string, base: Base): URL | undefined => {
  if (!path.startsWith("/")) return undefined;
  const url = URL.parse(`${base.prefix}${path}`, base.origin);
  if (url?.origin !== base.origin) return undefined;
  const inside = url.pathname === base.prefix || url.pathname.startsWith(`${base.prefix}/`);
  return inside ? url : undefined;
};

/** A path on the API at `baseUrl`, checked by the rule an API Client sends by: under its origin and path. */
export const pathOn = (baseUrl: string): z.ZodTemplateLiteral<`/${string}`> => {
  const base = baseOf(baseUrl);
  const expected = `must be a path on ${apiUrlOf(base)}, starting with a single /`;
  return z
    .templateLiteral(["/", z.string()], { error: expected })
    .refine((path) => resolvedOn(path, base) !== undefined, { error: expected });
};
