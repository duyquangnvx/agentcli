---
status: accepted
---

# Subpaths share private helpers through src/internal/

Code under `src/setup/`, `src/auth/` and `src/testkit/` imports the kernel through `../index.ts` (ADR 0016), and may also import `src/internal/`, which holds helpers the kernel and the subpaths share without making them part of the public API. `src/internal/` imports nothing from the kernel or a subpath, so it never becomes a back door to kernel internals. Oxlint's `no-restricted-imports` holds both rules.

Without it, each subpath kept its own copy of a helper the public entry should not export: `parseJson` existed four times, and one copy swallowed every error. tsdown puts `src/internal/` in the chunk the entries share, so the package still ships one copy.

## Considered Options

- Export the helpers from `../index.ts`: rejected, since every export is API a CLI author can import and we must keep.
- Keep one copy per subpath: rejected for the drift above.
