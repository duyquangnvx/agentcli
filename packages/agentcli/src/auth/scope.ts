import { z } from "zod";

import { SCOPE_TOKEN } from "./grant.ts";

export const ScopeRequirement: z.ZodObject<{ scope: z.ZodArray<z.ZodString> }> = z.object({
  scope: z
    .array(z.string().regex(SCOPE_TOKEN, "a scope-token is one or more of RFC 6749's NQCHAR"))
    .min(1, "name at least one scope-token")
    .refine((tokens) => new Set(tokens).size === tokens.length, "name each scope-token once"),
});

export type ScopeRequirement = typeof ScopeRequirement;

export const missingScope = (
  needed: readonly string[],
  granted: readonly string[],
): readonly string[] => needed.filter((token) => !granted.includes(token));

export const scopeTokens = (scope: string): string[] => scope.split(" ");
