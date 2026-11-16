# 06: Finish the Output module and tidy the prefix

Status: resolved

**What to build:** What ticket 05 left open after review. The CLI's execute step still builds the version and schema results, merges `--input`, and prints help itself instead of only sequencing resolve, parse, invoke and output. The error half of the Envelope (`ErrorBody` and turning a `CliError` into it) still lives in the errors module. Review also flagged, as judgement calls: the CLI name plus command path is rebuilt in several places and joined into a label in several more; rendering a Command Line with that prefix and shell quoting is repeated in help and invocation; the Output module's `write`/`Written` names suggest I/O though it is pure; and some doc comments state what rather than why.

**Blocked by:** None (can start immediately)

**Status:** needs-triage

- [ ] Execute only sequences resolve, parse, invoke and output; help text goes out through the Output module
- [ ] The errors module holds only error types; the Envelope's error shape lives with the success shape
- [ ] One place builds the prefix and its label, and one call renders a full Command Line for display
- [ ] Every existing test passes unchanged
