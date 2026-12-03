---
status: accepted, amended by ADR 0047
---

# One package with setup, auth and testkit as subpaths, built by tsdown

`@duyquangnvx/agentcli` is the one published package. The kernel is its main entry, and setup, auth and the testkit are its subpaths `@duyquangnvx/agentcli/setup`, `/auth` and `/testkit`, with their code in `src/setup/`, `src/auth/` and `src/testkit/`. tsdown bundles the four entries as ESM and puts the shared kernel in one chunk, so every entry runs on one copy of it. This supersedes ADR 0015.

Separate packages made an Author install and pin four versions that had to match, and a mismatch or a duplicate install ran two kernels, where a `CliError` from setup or auth lost its code. One package makes that state impossible and drops the peer dependencies between our own packages.

The boundary ADR 0015 got from `package.json` is now a Biome `noRestrictedImports` rule: code under a subpath's folder imports the kernel only through `../index.ts`. The kernel stays one entry with no internals exported; the split into a transport-free core waits for a second transport, as before.

`tsdown`'s `exports.devExports: "source"` writes `exports` with a `source` condition for the workspace's tests, typecheck and examples, and `publishConfig.exports` without it for the published package. `package.json`'s `exports` is generated, so a build rewrites it.

## Considered Options

- Keep the sibling packages (ADR 0015): rejected for the version matching above.
- Subpaths built by `tsc`, one `.js` per source file: rejected, since `exports` and `publishConfig.exports` for four entries would be kept in sync by hand, where tsdown writes both from its `entry`.
