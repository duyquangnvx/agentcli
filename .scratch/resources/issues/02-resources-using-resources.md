# 02: Resources that use other resources

Status: resolved

Replaced by [the kernel spec](../../kernel/spec.md)'s slices, which built it.

**What to build:** `uses` on `defineResource`. Instances shared per definition, created in dependency order, disposed in reverse; a failed `create` disposes what was created; environment and errors joined transitively; `createCli` issues for one variable with two schemas, one code with two Exit Classes, and an `undefined` resource. The how-to "Share a resource between commands"; ADR 0011 moves to `accepted`. See `../spec.md`.

**Blocked by:** 01, ../../docs-lint/issues/01-fenced-blocks.md

- [x] With `repo` using `db`, a command using both gets one `db` instance; `create` order is db, repo; `dispose` order is repo, db
- [x] A throwing `repo.create` disposes `db` and fails the call with repo's error, even when `db`'s `dispose` throws too
- [x] A command using only `repo` fails `MISSING_ENV` naming `db`'s variable, and `--schema` lists `db`'s Error Codes
- [x] Two resources declaring `DB_URL` with different JSON Schemas is a `createCli` issue; two equal `z.string()` declarations are not
- [x] A refinement across two variables of one resource's `env` still reports its error
- [x] Replacing `repo` in a test creates no `db` and needs no `DB_URL`
- [ ] The how-to's commands pass `checkDocs`
