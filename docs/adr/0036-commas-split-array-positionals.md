---
status: accepted
---

# Commas split an array positional too

Amends [ADR 0008](0008-commas-split-array-flags.md). A positional of an array field splits on commas and trims each item, as an array flag does, so `ztask issue bulk-update TMTE-157,TMTE-158` gives two items, and its Command Line renders them as `TMTE-157 TMTE-158`. Before this, the positional gave one item, `"TMTE-157,TMTE-158"`, which the command had to split itself, and its dry run rendered the JSON form `'["TMTE-157,TMTE-158"]'` that an agent read as one malformed key. An item that holds a comma is passed as a JSON array, `'["a,b"]'`, as for a flag. A scalar positional, such as a title, and an array of objects or JSON are not split, since there a comma is part of the text or JSON syntax.

## Considered Options

- A command declaring which array positionals split: rejected. Every CLI author would have to learn the option and choose it, and a command that forgets it fails the same silent way.
- Never splitting a positional, only rendering it as a bare word: rejected. The command still has to split it, and a caller typing commas from gh, kubectl or npm still gets one wrong item.
- Splitting inside the command with a schema transform: rejected. The stored input no longer matches what the Command Line parses to, so the round-trip breaks.
