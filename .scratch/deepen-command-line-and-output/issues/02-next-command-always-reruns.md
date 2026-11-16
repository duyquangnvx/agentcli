# 02: A Truncation's `next.command` always reruns

Status: resolved

**What to build:** The Command Line module renders an input into the shortest Command Line (an unquoted argv array; quoting happens where it is shown). Help examples and a Truncation's `next.command` use it. Invocation receives the CLI name plus path and renders `next` itself, with no injected callback. A positional value starting with `-` is rendered in flag form, so the reproduction in `../spec.md` (`x list --q --foo` → `next` fails with `UNKNOWN_FLAG`) yields a Command Line that runs. Write the failing reproduction test first.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Running the `next.command` from the reproduction returns the next page instead of `UNKNOWN_FLAG`
- [ ] Round-trip tests at the module's interface: `validate(parse(render(x))) == validate(x)` for strings, numbers, booleans (true and false), positionals, defaults omitted
- [ ] Help examples and `next.command` come from the same render
- [ ] Invocation no longer takes a command-line callback
