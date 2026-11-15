# Deepen the Command Line and Output modules

## Why

Knowledge of how an input maps to a **Command Line** and back is spread across parsing, help, input validation, lint and invocation. The round-trip that a Truncation's `next.command` depends on has no owner, and it is broken today: a positional value starting with `-` renders into a Command Line that fails with `UNKNOWN_FLAG` when run. Prototype reproduction:

```
command: list, positionals ["q"], input { q: string, offset: number = 0 }
call:    x list --q --foo        → truncated
next:    "x list --foo --offset 1"   → UNKNOWN_FLAG: Unknown flag --foo
```

Writing a call's output (Envelope or human text, stderr notes, error formatting) is likewise mixed into the CLI's top-level execute step, and the JSON-vs-TTY mode is decided in two places.

## Decisions

### Command Line module

- One module per Command, built once and cached, owns: parsing argv into globals and raw input values, rendering an input into the shortest Command Line as an unquoted argv array, the usage line, and mapping schema issues to flag names. It also owns walking the Command Tree (the path is part of the Command Line) and the global flag table.
- Shell quoting and joining is a separate small step used where a Command Line is shown (help examples, `next.command`).
- Invariant, tested at the module's interface: `validate(parse(render(x))) == validate(x)` for every valid input. Comparison is after schema validation, so render may omit flags equal to their default.
- Render rules that keep the invariant:
  - a positional value starting with `-` is rendered in flag form (`--q --foo`), not after `--`;
  - a `json`-kind field is always rendered as `JSON.stringify(value)`;
  - an empty array, or one with an item that would parse as something else (e.g. starts with `[`), is rendered as a single JSON array value.
- Invocation receives the CLI name plus path as a prefix and renders `next` itself; no injected command-line callback.
- Lint keeps its positional rules, reading fields from the module. `--input` JSON/file/stdin reading stays outside the module.

### Output module

- Takes an outcome or error plus a mode `{ json, fields?, render? }` and returns stdout, stderr, exit code and the Envelope object (when JSON).
- Owns: the success/error Envelope shape and its extras (`dryRun`, `next`), `--fields` projection and the rule that it disables `render`, the default usage hint, stderr notes (dry run, `more:`), human error formatting, and the output contract text shown in help.
- The JSON mode is decided once, before resolving the command, by scanning argv through the Command Line module; `--json` and `--json=true` both count.
- The in-process `run()` uses the returned Envelope object instead of re-parsing stdout.
- The module is named for output, not Envelope: GLOSSARY keeps Envelope to the JSON object only.

### Rejected

- Rendering `--help` from the `--schema` description model: once both read the Command Line module, the remaining difference is wording, and help would have to recover kind and positional data from JSON Schema.
