# 01: The Framework Line comes before the data

Status: resolved

**What to build:** The `framework-line-first` testkit check, and the contract stated in ADR 0006, the README and root `--help`'s output contract. See `../spec.md`.

**Blocked by:** testkit 01

- [x] A fake binary that writes its `next` line after the data fails `framework-line-first`; the example CLI passes: done in [testkit-package 05](../../testkit-package/issues/05-jobs-framework-line-docs.md)
- [x] `todo list 2>&1 | head -c 200` on a store with more items than the default limit keeps the `{"next":…}` line
- [x] README and `todo --help` state that the Framework Line is the last line of stderr and is written before the data
- [x] A `### Changed` line in CHANGELOG
