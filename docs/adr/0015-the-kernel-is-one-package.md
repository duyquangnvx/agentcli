---
status: superseded by ADR 0016
---

# The kernel is one package; setup, testkit and auth are sibling packages

The repo is a pnpm workspace. The kernel, everything one call needs, is one package, `@duyquangnvx/agentcli`, with no subpath exports. Setup, the testkit and auth are each a sibling package built on its public entry, and every package is released together under one version. This replaces the one package with `agentcli/setup`, `agentcli/testkit` and `agentcli/auth` subpaths: a package boundary enforces "an extension imports only the public entry" through `package.json` instead of a Biome rule, and an extension can no longer reach the kernel's internals. The kernel exports `configDir`, since the env file, setup's record and auth's tokens share one config folder.

The kernel is not split into a transport-free core and a CLI layer. With one transport the split would have one adapter, which makes the seam hypothetical. Split when a second transport for the same Command is real, such as MCP.

## Considered Options

- One package with subpaths: rejected for the reason above. It was the map's choice before the kernel rewrite.
- `core` and `cli` packages: rejected until a second transport exists.
- Independent versions per package: rejected because extensions move in lockstep with the Contract, and the release tool publishes one version for a workspace.
