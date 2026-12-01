---
status: accepted
---

# Number flags read JSON numbers, integer flags read decimal digits

A flag or positional of a `number` field reads its word as a JSON number (RFC 8259), and one of an `integer` field as decimal digits, `-?(0|[1-9][0-9]*)`; any other word fails `INVALID_INPUT` naming the flag, the form it expects and the word it got. Before this, `Number(raw)` read `0x2` as 2, `1e1` as 10 and `' 2'` as 2, so a strict schema could not tell them from `2` or `10`, and a word that was not a number reached the schema as a string, reported as "expected number, received string". The grammar says only whether a word is a number; its range (`.positive()`, `.min()`) stays the schema's. A union of integer and number reads as a number. The parser marks such a word and the call refuses it after `--confirm` is required and before the schema runs, whatever the schema would do with it, so a destructive call without `--confirm` still fails `CONFIRMATION_REQUIRED` first, and a `--confirm` outside the grammar fails `CONFIRMATION_MISMATCH` as ADR 0010 states. A string inside a JSON array, `--ids '["0x1"]'`, was written as JSON, so it is no word and the schema judges it, as it judges `--input`. The JSON grammar is matched by its RFC 8259 production rather than `JSON.parse`, which also takes surrounding whitespace such as `' 2'`.

## Considered Options

- Strict digits for integer fields only, `Number()` for number fields: rejected. `0x2`, `+2`, `Infinity` and `.5` stay as loose for a `z.number()` flag, and `--input` already reads numbers as JSON.
- Decimal digits without an exponent for every number field: rejected. `JSON.stringify` renders `1e21` as `1e+21`, so the Command Line of such a value would no longer parse back to it.
- Letting a non-number word reach the schema as a string: rejected. The schema's message names the wrong problem for `0x2`, and a schema with `.catch()` would take the word silently.
- Refusing the word while the words are parsed: rejected. It would fail before `--confirm` is required, breaking ADR 0010's order.
