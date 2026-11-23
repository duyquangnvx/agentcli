# 01: `docs/contract.md` ships and names a check for each rule

Status: resolved

Built by 79ba17e. Review fixes in afc82b8.

**What to build:** `docs/contract.md` with every rule of `../spec.md` "`docs/contract.md`", grouped caller- and Operator-facing, each linking its ADR and naming its testkit check or the type or ADR that guarantees it. `package.json` `files` ships it; `test:pack` asserts the installed package holds it. See `../spec.md`.

**Blocked by:** the last tickets of Sprints 1–8 (see the map)

- [x] Every rule names a check, a type or an ADR
- [x] `pnpm pack --dry-run` lists `docs/contract.md`, and `test:pack` fails without it
- [x] README links it
