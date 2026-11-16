# 05: Output module

Status: resolved

**What to build:** Writing a call's output moves into one Output module: given an outcome or error plus a mode (`json`, optional `--fields`, optional human `render`), it returns stdout, stderr, the exit code and the Envelope object when JSON. It owns the Envelope shape and its extras (moved out of the errors module), `--fields` projection and the rule that it disables `render`, the default usage hint, stderr notes for dry runs and truncation, human error formatting, and the output contract text that help shows. The in-process `run()` uses the returned Envelope instead of re-parsing stdout. See `../spec.md`; GLOSSARY keeps "Envelope" for the JSON object only, so the module is named for output.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] The CLI's execute step only sequences resolve, parse, invoke and output
- [ ] The errors module holds only error types
- [ ] The output contract text in help lives beside the Envelope shape it describes
- [ ] `run()` no longer parses stdout or swallows a JSON parse error
- [ ] Every existing test passes unchanged
