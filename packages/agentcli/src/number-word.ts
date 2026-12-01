import type { Kind } from "./schema.ts";

export type NumberKind = "integer" | "number";

const DECIMAL_INTEGER = /^-?(?:0|[1-9][0-9]*)$/;
const JSON_NUMBER = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;

const NUMBER_WORDS: Readonly<Record<NumberKind, { grammar: RegExp; form: string }>> = {
  integer: { grammar: DECIMAL_INTEGER, form: "a whole number in decimal digits" },
  number: { grammar: JSON_NUMBER, form: "a number written as JSON" },
};

export const isNumberKind = (kind: Kind | undefined): kind is NumberKind =>
  kind === "integer" || kind === "number";

export class NotANumber {
  readonly kind: NumberKind;
  readonly word: string;

  constructor(kind: NumberKind, word: string) {
    this.kind = kind;
    this.word = word;
  }

  get message(): string {
    return `expects ${NUMBER_WORDS[this.kind].form}, got ${JSON.stringify(this.word)}`;
  }
}

export const numberOf = (kind: NumberKind, word: string): number | NotANumber =>
  NUMBER_WORDS[kind].grammar.test(word) ? Number(word) : new NotANumber(kind, word);

export const asWritten = (value: unknown): unknown => {
  if (value instanceof NotANumber) return value.word;
  return Array.isArray(value) ? value.map(asWritten) : value;
};
