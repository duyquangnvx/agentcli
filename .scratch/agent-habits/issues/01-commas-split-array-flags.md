# 01: Commas split an array flag

Status: ready-for-agent

**What to build:** An array field's flag splits its value on commas and trims items; an item containing a comma is passed as a JSON array and renders as one. ADR 0008 records why. See `../spec.md`.

**Blocked by:** None

- [ ] `todo add X --tags home,food` and `--tags home --tags food` give `["home","food"]`; `--tags "home, food"` too
- [ ] `--tags '["a,b"]'` gives `["a,b"]`; rendering `{ tags: ["a,b"] }` gives a Command Line that parses back to it (round-trip test)
- [ ] A number array: `--ids 1,2` gives `[1,2]`
- [ ] A positional array value with a comma is not split
- [ ] `docs/adr/0008-commas-split-array-flags.md` (one paragraph plus Considered Options: repeat-only, reject commas)
- [ ] README's flag syntax line and any how-to that shows array flags say commas work
- [ ] A `**Breaking:**` line under `## Unreleased` in CHANGELOG.md: a value with a comma is now several items
