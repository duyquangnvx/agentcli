---
status: accepted
---

# agentcli and the CLIs built on it are bundled by tsdown

This amends ADR 0016, whose one package with subpaths stands, on how it is built. tsdown bundles `@duyquangnvx/agentcli`'s five entries (the kernel, `/setup`, `/auth`, `/http` and `/testkit`) as ESM, and `exports.devExports: "source"` writes `exports` with the `source` condition and `publishConfig.exports` from those entries, so adding an entry is one line in `tsdown.config.ts`. `test:pack` fails when a build rewrites `exports`. Types come from `isolatedDeclarations`, which also keeps every public export's type written out where an Author reads it.

A CLI built on agentcli bundles its bin with tsdown too, as [Ship a CLI](../../packages/agentcli/docs/guides/ship-a-cli.md#build) and both examples do. Each module Node opens at startup costs a file read, and an antivirus that scans each file on open makes that tens of milliseconds a file: a bundled bin loads 2 modules for `--version` where a `tsc` build loads about 110. `examples/bundle.test.ts` fails when a bundled example loads any file outside its `dist/`. Because the bin inlines agentcli, that startup cost does not depend on how agentcli itself is built; the package uses tsdown for its `exports`, and so that the tool the guide gives Authors is the one the repo builds with.

tsdown is pre-1.0, so a minor upgrade may break; its version is raised by hand, one pull request at a time, with `test:pack` and `examples/bundle.test.ts` as the check. Revisit when tsdown is no longer maintained, or when Node can load a package installed by npm from one file or a snapshot, so that bundling no longer saves file reads.

## Considered Options

- Build the package with `tsc`, one `.js` per source file: rejected. `exports` and `publishConfig.exports` for five entries would be written by hand, and the repo would build differently from what it tells Authors.
- Leave how to build the bin to each Author: rejected. A CLI built file by file starts slowly on exactly the machines where an agent runs it most.
- A `@duyquangnvx/agentcli/build` preset wrapping tsdown's `defineConfig`: rejected. The config is a few lines, and the preset would make tsdown a dependency of every CLI for one caller's convenience.
- Check in `checkConformance` that an Author's bin is bundled: rejected. Conformance checks what an agent sees a CLI do, not how it is packaged.
