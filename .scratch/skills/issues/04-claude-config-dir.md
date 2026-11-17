# 04: Link under `CLAUDE_CONFIG_DIR`

Status: ready-for-agent

**What to build:** `setup` and `update` declare an optional `CLAUDE_CONFIG_DIR`; the default link folder is `$CLAUDE_CONFIG_DIR/skills` when it is set. See `../spec.md` "`globalSetup`".

**Blocked by:** 02

- [ ] With `CLAUDE_CONFIG_DIR` passed through `env`, the default link goes under it and is recorded there
- [ ] `setup --help` lists `CLAUDE_CONFIG_DIR`
- [ ] A `### Changed` line in CHANGELOG
