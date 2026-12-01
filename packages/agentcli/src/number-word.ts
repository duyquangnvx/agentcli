import type { Kind } from "./schema.ts";

const DECIMAL_INTEGER = /^-?(?:0|[1-9][0-9]*)$/;
const JSON_NUMBER = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;

export type NumberKind = "integer" | "number";

const NUMBER_WORDS: Readonly<Record<NumberKind, { grammar: RegExp; form: string }>> = {
  integer: { grammar: DECIMAL_INTEGER, form: "a whole number in decimal digits" },
  number: { grammar: JSON_NUMBER, form: "a number written as JSON" },
};

export const isNumberKind = (kind: Kind | undefined): kind is NumberKind =>
  kind === "integer" || kind === "number";

export const numberOf = (kind: NumberKind, word: string): number | string =>
  NUMBER_WORDS[kind].grammar.test(word) ? Number(word) : word;

export const notANumber = (kind: NumberKind, word: string): string =>
  `expects ${NUMBER_WORDS[kind].form}, got ${JSON.stringify(word)}`;
