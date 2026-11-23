# 04: Relative links resolve

Status: wontfix

Dropped with [docs-lint](../spec.md).

**What to build:** `checkDocs` fails a relative Markdown link to a file that does not exist as `doc-link`, resolving `docs/…` from a `SKILL.md` against the declared docs folder, as it will be once installed. See `../spec.md` "What fails".

**Blocked by:** 01

- [ ] A link to a missing file fails, naming the file and line
- [ ] `[deploy](docs/deploy.md)` in a `SKILL.md` passes when the declared docs folder holds `deploy.md`
- [ ] `https://…` links and `#anchor` links are not checked
