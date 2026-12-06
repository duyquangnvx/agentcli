---
status: accepted, amended 2026-12-05
---

# Subpaths share private helpers through src/internal/

Amended 2026-12-05: names what belongs in `src/internal/`, and keeps `signIn` in `/testkit`, reaching the Loopback Grant through `internal/loopback-host.ts`.

Code under `src/setup/`, `src/auth/` and `src/testkit/` imports the kernel through `../index.ts` (ADR 0016), and may also import `src/internal/`, which holds helpers the kernel and the subpaths share without making them part of the public API. `src/internal/` imports nothing from the kernel or a subpath, so it never becomes a back door to kernel internals. Oxlint's `no-restricted-imports` holds both rules.

Without it, each subpath kept its own copy of a helper the public entry should not export: `parseJson` existed four times, and one copy swallowed every error. tsdown puts `src/internal/` in the chunk the entries share, so the package still ships one copy.

`src/internal/` holds four kinds of module (amended 2026-12-05): utilities such as `json.ts` and `atomic-file.ts`; wire facts a producer and a checker share, such as the ready line both the kernel writes and the testkit reads; shared domain modules, such as `manifest.ts`, the one reader of a CLI's `package.json` that the kernel, `/setup` and `/testkit` each ask their own question of; and the privileged channel `SURROUNDINGS`, through which a subpath reaches what a call was given without a public option.

`internal/loopback-host.ts` is the deliberate channel between `/auth` and `/testkit` (amended 2026-12-05): `/auth` launches the Loopback Grant's listener through the host it defines, and the testkit's `signIn` replaces that host to run the listener in-process. `signIn` stays in `/testkit`.

## Considered Options

- Export the helpers from `../index.ts`: rejected, since every export is API a CLI author can import and we must keep.
- Keep one copy per subpath: rejected for the drift above.
- Move `signIn` from `/testkit` to `/auth` (2026-12-05): rejected. It would ship a test helper in a production entry, and letting `/testkit` import `/auth` instead would add the first edge from one subpath to another.
