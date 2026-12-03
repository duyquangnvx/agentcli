---
status: accepted
---

# agentcli and the CLIs built on it are bundled by tsdown

Amends [ADR 0016](0016-one-package-with-subpaths.md), whose one package with subpaths stands, on why it is built by tsdown. One copy of the kernel is not that reason: `tsc` output, with each entry importing the kernel by relative path, loads one copy too. The reason is that tsdown writes `exports` and `publishConfig.exports` from its entries, now five with `/http`, and `test:pack` fails when a build rewrites them. Its types come from `isolatedDeclarations`, which also keeps every public export's type written out where an author reads it. The import boundary 0016 put in Biome is now Oxlint's, as [ADR 0018](0018-subpaths-share-src-internal.md) says.

A CLI built on agentcli bundles its bin with tsdown too, as both examples do, because every module Node opens at startup costs a file read; [Ship a CLI](../../packages/agentcli/docs/guides/ship-a-cli.md#build) gives the numbers. `examples/bundle.test.ts` fails when a bundled example loads any file outside its `dist/`. Since the bin inlines agentcli, that cost does not depend on how agentcli itself is built: the package uses tsdown for its `exports`, and so that the repo builds with the tool the guide gives authors.

tsdown is pre-1.0, so a minor upgrade may break; its version is raised by hand, one pull request at a time, with `test:pack` and `examples/bundle.test.ts` as the check. Revisit when tsdown is no longer maintained, or when Node can load a package installed by npm from one file or a snapshot, so that bundling no longer saves file reads.

## Considered Options

- Leave how to build the bin to each author: rejected. A CLI built file by file starts slowly on exactly the machines where an agent runs it most.
- A `@duyquangnvx/agentcli/build` preset wrapping tsdown's `defineConfig`: rejected. The config is a few lines, and the preset would make tsdown a dependency of every CLI for one caller's convenience.
- Check in `checkConformance` that an author's bin is bundled: rejected. Conformance checks what an agent sees a CLI do, not how it is packaged.
