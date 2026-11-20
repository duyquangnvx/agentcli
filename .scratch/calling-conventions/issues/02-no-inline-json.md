# 02: Help, docs and hints never show inline JSON input

Status: resolved

Replaced by [the kernel spec](../../kernel/spec.md)'s slices, which built it.

**What to build:** Help's `--input` line names `@file` and `-` only; the two hints in `src/input.ts` and README and how-tos use `--input @file.json` or `--input -` with a heredoc; docs lint fails a documented `--input` whose value starts with `{` or `[`. Inline JSON still parses. See `../spec.md`.

**Blocked by:** docs-lint 01

- [ ] `todo add --help` shows `--input` as `@file or - (stdin)` and no inline example
- [ ] No rendered example in help or `--schema` holds `--input`
- [ ] The `STDIN_IS_TTY` and `INVALID_JSON` hints name `@file` and `-`, not inline JSON
- [ ] `todo add --input '{"title":"x"}'` still works
- [ ] A doc with `todo add --input '{"title":"x"}'` fails `checkDocs`
- [ ] README and `docs/how-to/*.md` pass
- [ ] A `### Changed` line in CHANGELOG
