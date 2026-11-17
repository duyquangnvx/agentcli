# 02: Resources that use other resources

Status: ready-for-agent

**What to build:** `uses` on `defineResource`. Instances shared per definition, created in dependency order, disposed in reverse; a failed `create` disposes what was created; environment joined transitively; `createCli` issues for one variable with two schemas and for an `undefined` resource. The how-to "Share a resource between commands"; ADR 0011 moves to `accepted`. See `../spec.md`.

**Blocked by:** 01

- [ ] With `repo` using `db`, a command using both gets one `db` instance; `create` order is db, repo; `dispose` order is repo, db
- [ ] A throwing `repo.create` disposes `db` and fails the call with repo's error
- [ ] A command using only `repo` fails `MISSING_ENV` naming `db`'s variable
- [ ] Two resources declaring `DB_URL` with different schemas is a `createCli` issue
- [ ] Replacing `repo` in a test creates no `db`
- [ ] The how-to's commands pass `checkDocs`
