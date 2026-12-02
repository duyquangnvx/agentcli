---
status: accepted
---

# A record flag takes key=value pairs

Amends [ADR 0008](0008-commas-split-array-flags.md). A flag of a record field, an object whose keys are open such as `z.record(z.string(), z.string())`, repeats and reads each occurrence as `key=value`, split at the first `=`, the value taken whole: no comma split and no trim, and `k=` gives `""`. A word that starts with `{` is a JSON object, as before, and occurrences of both forms merge; a key given twice fails `REPEATED_FLAG` ([ADR 0041](0041-a-flag-that-is-not-an-array-is-given-once.md)), and a word with no `=` fails `INVALID_INPUT` naming the flag and the `key=value` form. A value is read by its schema's kind with a flag's grammar: a string or enum as written, a number or integer as [ADR 0038](0038-number-flags-read-json-numbers.md) states, a boolean as `true` or `false`; a record whose values are objects, arrays or JSON takes only JSON. A rendered Command Line writes one `--set k=v` per key, or the whole map as one JSON object when a key holds `=` or starts with `{`, so it still parses back to its input. A record field cannot be a positional, which fails `createCli`, since one word holds only one pair.

Before this, a command whose items were `field=value` pairs declared a string array, and `--set "name=Tien Len,native_version=9"` was split into two items by ADR 0008's comma rule, indistinguishable from two flags. Those items were a map all along; declaring the type that says so gives the right grammar without an option to learn, as `gh api -f key=value` and `docker -e K=V` read their pairs.

## Considered Options

- A per-field option that keeps each occurrence of an array flag whole: rejected for now. The author who needs it must know to set it, the one that forgets splits silently (the reasoning of [ADR 0036](0036-commas-split-array-positionals.md)), and an item holding a comma already has the JSON array form. Deferred until a CLI needs verbatim items that are not pairs.
- Rendering a record always as JSON: rejected. A dry run's call is what an agent copies, and `--set k=v` is the form it would type.
- A record positional read by the same rule: rejected. One word holds one pair, so it would teach a form that works only halfway.
