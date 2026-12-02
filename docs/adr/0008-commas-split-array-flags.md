---
status: accepted, amended by ADR 0036 and ADR 0042
---

Amended by [ADR 0036](0036-commas-split-array-positionals.md): an array positional splits on commas too; a scalar positional does not. Amended by [ADR 0042](0042-a-record-flag-takes-key-value-pairs.md): a record flag takes `key=value` pairs, never split on commas.

# Commas split an array flag

A flag of an array field splits its value on commas and trims each item, so `--tags home,food`, `--tags "home, food"` and `--tags home --tags food` give the same input. Agents type commas because gh, kubectl and npm read them, and before this a comma silently made one item, `"home,food"`, that later filters never matched. An item that holds a comma is passed as a JSON array, `--tags '["a,b"]'`, and rendering writes such an array that way, so a rendered Command Line still parses back to its input. Positional values, `--input` JSON, and items of object or JSON kind are not split: there a comma is either part of the text or JSON syntax.

## Considered Options

- Repeat-only, a comma is a plain character: rejected, the habit fails silently.
- Reject a comma in an array flag's value: rejected, it turns a common, unambiguous call into an error and still needs the JSON form for a real comma.
