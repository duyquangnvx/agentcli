# 03: Round-trip holds for `json` fields and arrays

Status: resolved

**What to build:** Close the remaining round-trip gaps in rendering a Command Line. A `json`-kind field holding a string such as `"123"` currently comes back as the number `123`; it must always render as `JSON.stringify(value)`. An array item starting with `[` currently gets spread into several items, and an empty array renders no flag at all; such arrays must render as a single JSON array value. Other arrays keep the repeated-flag form.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] A `json` field with a string value round-trips as a string
- [ ] An array with an item like `"[wip]"` round-trips with that exact item
- [ ] An empty array on an optional field without a default round-trips as `[]`, not missing
- [ ] Plain arrays still render as repeated flags
