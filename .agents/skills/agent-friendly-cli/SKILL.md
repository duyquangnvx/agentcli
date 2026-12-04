---
name: "agent-friendly-cli"
description: "Design, build, or review command-line tools so AI agents and scripts can run them reliably. Use whenever creating a CLI, adding commands/flags/output to one, wrapping an API as a CLI, or auditing a CLI for agent or automation use."
---

# Agent-Friendly CLI Design

An agent drives a CLI through a loop: run a command, read stdout/stderr and the exit code, decide the next step. It cannot answer prompts, cannot see colors, pays for every token of output, and will sometimes invent flags or values. Every convention below follows from those facts. None of them hurt human users; they also make the tool better for scripts and CI.

Keep the existing CLI framework (Cobra, clap, Typer, Click, oclif, commander...). These are conventions layered on top, not a reason to switch frameworks.

## How to use this skill

- **Building or extending a CLI:** apply the conventions while writing the code. Sections 1-5 matter most; do them first.
- **Reviewing an existing CLI:** run the checklist at the end against the actual tool (execute it where possible rather than reading code only), then report findings ranked by impact with a concrete fix for each.
- **Wrapping an API:** mirror the API's resources as nouns, its operations as verbs, and accept the API's request body as raw JSON (section 6).

## 1. Never block on input

An agent waiting on a prompt hangs until timeout, which is the worst failure mode because it gives no error to learn from.

- Every value must be passable via flag, env var, or stdin.
- When stdin is not a TTY, never prompt. If a required value is missing, exit non-zero immediately and name the missing flag.
- A confirmation is a flag that names its target, never a prompt: `tool db drop users --confirm users`.
- Auth must work headlessly: token via env var or file, not only a browser OAuth flow.
- A command that needs a permission, such as an OAuth scope, says so in its help and schema, and checks the stored sign-in holds it before calling the API, so the agent learns it lacks one without spending the call.

## 2. stdout is data, stderr is everything else

Agents parse stdout and pipe it through `jq`, `grep`, `head`. Anything non-data on stdout breaks that.

- Results go to stdout; logs, progress, warnings go to stderr.
- Provide `--json` (or `--output json`) on every command that returns data. Auto-switching to JSON when stdout is not a TTY is a reasonable default.
- No ANSI colors, spinners, progress bars, or box-drawing when not a TTY. Respect `NO_COLOR`.
- Keep the JSON shape stable across commands and versions: same envelope, same field names for the same concepts. Treat it as an API contract.
- For large or streaming result sets, emit NDJSON (one object per line).

## 3. Errors the agent can act on

The agent decides its next step from the error. A vague error leads to guessing; a precise one leads to a fix.

- Exit code `0` only on success. Use distinct codes for distinct classes and document them, e.g. `1` general, `2` usage/invalid input, `3` not found, `4` retryable (rate limit, transient), `5` permission.
- In JSON mode, emit errors as JSON too: `{"error": {"code": "MISSING_FLAG", "message": "...", "hint": "pass --env dev|prod", "retryable": false}}`.
- Messages say how to fix: list valid values, show the correct invocation.
- Fail fast on unknown commands and flags. Do not auto-correct ("did you mean..." that then runs something); an agent should get a hard error and the valid options.
- Validate input strictly before doing work.

## 4. Self-describing

Agents learn the tool from `--help`. If a capability isn't in help, it effectively doesn't exist.

- Layered help: `tool --help` lists subcommands with one-line summaries; `tool <cmd> --help` gives full detail.
- Every subcommand's help includes at least one complete, copy-pasteable example.
- Document `--json`, exit codes, and env vars in help, not only in a README.
- Consistent grammar: `tool <noun> <verb>` (`tool user list`, `tool user get <id>`). Same flag names for the same meaning everywhere (`--limit`, `--json`, `--confirm`, `--dry-run`).
- Optional but valuable: `tool schema <cmd>` returning the JSON Schema of input and output, and `tool --version` that is cheap and reliable.

## 5. Spend context sparingly

Output lands in the agent's context window. A list command that dumps 10,000 rows evicts everything else the agent knew.

- Default to concise: list commands return a bounded page of summary fields; details come from `get` or `--include-*`.
- Support `--limit` / pagination and field projection (`--fields id,name`).
- When truncating, say so and how to get more (`"truncated": true, "next": "--page 2"`).
- Avoid repeated warnings and banners.
- Print what the next command can take, never content an agent cannot read: write binary or bulky content (images, archives, generated files) to a file and print its path, never bytes or base64; show a file the CLI sends by its path, size and type.

## 6. Two input paths

Flags are ergonomic for humans but can't express nested structures cleanly; agents generate JSON more reliably than long flag chains.

- Keep convenience flags for common cases.
- Also accept a raw JSON payload via stdin or `--data @file.json` / `--data '<json>'`, mapping directly to the underlying API schema.
- Read from stdin (`-`) wherever a file is accepted.

## 7. Safe by construction

Agents make mistakes and retry. Design so that mistakes are cheap and retries are harmless.

- `--dry-run` on every mutating command, showing exactly what would change.
- Idempotency: re-running the same command yields the same end state (`apply`-style declarative commands, or `--if-not-exists`).
- A destructive operation runs only when `--confirm` repeats the target it acts on (`tool app delete web-1 --confirm web-1`), and fails when the two differ. A bare `--yes`/`--force` confirms nothing: agents add it by reflex once they have seen it. The dry run hands back the confirmed call; no example, hint or error does, since an agent copies those as written.
- Harden input against invented or malformed values: reject path traversal, control characters, and IDs that don't match the expected format. Keep this layer thin and easy to remove; it compensates for model error rather than defining behavior.

## 8. Composable and deterministic

- Output IDs that the next command accepts, so commands chain.
- Stable ordering of results; no hidden defaults that depend on time or machine state.
- Config precedence: flags > env vars > config file (`~/.config/<tool>/`) > defaults.

## Review checklist

Run these against the tool. Each failure is a finding.

```
[ ] tool <cmd> </dev/null   never hangs waiting for input
[ ] tool <cmd> --json | jq . always parses, including on error
[ ] stdout contains only data; logs/progress go to stderr
[ ] no ANSI codes when piped (tool <cmd> | cat -v)
[ ] non-zero exit on every failure; codes are documented
[ ] errors name the problem and the fix
[ ] unknown flag/command -> hard error, no auto-correct
[ ] every --help has a runnable example
[ ] list commands are bounded by default and support --limit
[ ] mutating commands support --dry-run
[ ] destructive commands require --confirm naming their target, not --yes/--force
[ ] auth works with an env var token, no browser
```

When reporting a review, rank findings by how badly they break an agent loop: hangs > unparseable output > misleading exit codes > unclear errors > context bloat > everything else.
