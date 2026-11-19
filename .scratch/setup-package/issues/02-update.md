# 02: `update`

Status: ready-for-agent

Blocked by: 01

**What to build:** Build `update`. It detects an npm global install (`<prefix>/lib/node_modules/<name>`, or `<prefix>/node_modules/<name>` on Windows, as a real directory) and fails as `NOT_GLOBAL_INSTALL` with the Setup Line as hint otherwise. It compares versions so that it never downgrades, and treats a release as newer than its own prerelease. It returns `upToDate` data. It does not sync Skills yet: its data has an empty `skills`. See the setup spec (`update`) and `../spec.md`.

- [ ] Behaviours: update
- [ ] An `## Unreleased` line in CHANGELOG
