---
"@duyquangnvx/agentcli": minor
---

**Breaking:** the main entry no longer exports `AgentcliFields`, `DOCS_ENTRY`, `isShipped` and `normalizePackagePath`, helpers only `/setup` used. `createCli`, `skillHeaderOf`, `skillIssues`, `update` and `checkInstall` now read `package.json` with one set of rules, so each fails a `bin` that is neither a path nor an object of paths, and a `bin` given as a path in a package with no `name`, which npm names after the package. To upgrade, drop imports of the four helpers; nothing replaces them.
