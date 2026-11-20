import { z } from "zod";

export const Tokens = z.object({
  input: z.number().int().nonnegative(),
  cacheWrites: z.number().int().nonnegative(),
  cacheReads: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
});
export type Tokens = z.infer<typeof Tokens>;

export const NO_TOKENS: Tokens = { input: 0, cacheWrites: 0, cacheReads: 0, output: 0 };

export const totalOf = (t: Tokens): number => t.input + t.cacheWrites + t.cacheReads + t.output;

export const sumTokens = (a: Tokens, b: Tokens): Tokens => ({
  input: a.input + b.input,
  cacheWrites: a.cacheWrites + b.cacheWrites,
  cacheReads: a.cacheReads + b.cacheReads,
  output: a.output + b.output,
});

export const RUN_TOKENS_GUESS: Tokens = {
  input: 1_000,
  cacheWrites: 30_000,
  cacheReads: 200_000,
  output: 3_000,
};

const PER_MILLION = 1_000_000;

// Anthropic API list prices in USD per million tokens, as of 2026-11-03; a cache write is the 5-minute one.
type PerMillion = Readonly<Record<keyof Tokens, number>>;

export const API_PRICES: Readonly<Record<string, PerMillion>> = {
  "claude-opus-5-5": { input: 4, cacheWrites: 5, cacheReads: 0.2, output: 20 },
  "claude-sonnet-5-5": { input: 2, cacheWrites: 2.5, cacheReads: 0.1, output: 10 },
  "claude-haiku-5-5": { input: 0.1, cacheWrites: 0.125, cacheReads: 0.01, output: 0.5 },
  "claude-fable-5-2": { input: 8, cacheWrites: 10, cacheReads: 0.2, output: 40 },
};

export function priceOf(model: string, tokens: Tokens): number | null {
  const price = Object.hasOwn(API_PRICES, model) ? API_PRICES[model] : undefined;
  if (price === undefined) return null;
  const usd =
    tokens.input * price.input +
    tokens.cacheWrites * price.cacheWrites +
    tokens.cacheReads * price.cacheReads +
    tokens.output * price.output;
  return usd / PER_MILLION;
}
