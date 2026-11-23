# 09: Name the token store

Status: ready-for-agent

**What to build:** Replace `store.ts`'s free functions with `openStore`, whose writes exist only under its lock, and move logout's repair path onto it, as decided in `../spec.md` under "Name the token store". Behaviour does not change; `login`, `logout`, `refresh`, `status` and `lock` tests guard it.

- [ ] `login.ts`, `auth.ts` and `logout.ts` use `openStore` and import no other store function
- [ ] Writing or clearing a token set or device flow outside `locked` is a type error, shown by a type-level test
- [ ] logout uses `store.inspect()` and `store.repair()`
- [ ] `lock.test.ts` tests the lock module directly; no other test imports from `src/store.ts`
- [ ] `pnpm check` passes
