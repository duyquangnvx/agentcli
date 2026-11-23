# 02: Testkit checks for contract rules a binary can show

Status: resolved

Built by 0ed0ee4. Review fixes in 9724a0a.

**What to build:** A testkit check for the contract rule a spawned binary can show and no check covers yet: SIGTERM past the grace exits 143 with no Error Line. See `../spec.md`. A wrong `--confirm` exiting 2 as `CONFIRMATION_MISMATCH` stays in the framework's own tests ([target](../../target/spec.md)): the testkit never adds a confirmation flag, since a broken guard would then delete for real.

**Blocked by:** 01

- [x] A fixture command that outlives the grace after SIGTERM exits 143, and the check passes it; one that prints an Error Line past the grace fails
- [x] `docs/contract.md` names the new check; an `### Added` line in CHANGELOG
