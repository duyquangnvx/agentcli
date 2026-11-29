---
status: accepted
---

# An Account's label matches regardless of case, and an Account not signed in is a Usage Error

Amends [ADR 0027](0027-one-token-set-per-account.md), where a label matched `--account` exactly and a value naming no stored Account failed `AUTH_REQUIRED`. `yt` labels each Account with its Channel handle, which YouTube answers in lowercase (`@ngontinhtruyen2025`) and treats as case-insensitive, so `--account @NgonTinhTruyen2025` failed `AUTH_REQUIRED` with the hint to sign in, although that Channel was signed in. The CLI could not fix it, since `--account` is resolved inside `auth` before any of its code runs.

A label is what a person reads, and case never tells two of them apart for a person. So `--account` matches a label after NFC normalization and lowercasing both sides, always, with no option. Keys still match exactly, since the provider decides them and they name store folders. There is still no trimming and no `@` added or dropped. An exact match has no priority over one in another case: every Account matched is a candidate, and several fail `ACCOUNT_AMBIGUOUS`, whose hint is to use the key. Two labels that differ only in case are therefore named by key, and agentcli still never picks one.

A value that names no Account while some are signed in is a wrong call, not a missing sign-in: it fails `ACCOUNT_NOT_FOUND`, a Usage Error (exit 2) with no `next`, listing the Accounts signed in, with the hint to name one of them or to run `login` to sign in another. With no Account signed in, any call fails `AUTH_REQUIRED` as before, with `--account` or without. `ACCOUNT_NOT_FOUND`, `ACCOUNT_REQUIRED` and `ACCOUNT_AMBIGUOUS` carry the Accounts they list in `details.accounts` as `[{ key, label }]`, so an agent reads them without parsing the message. `logout --account` matches labels the same way, and a value naming none is still taken as a key, so `logout` stays idempotent and still clears a damaged Account.

## Considered Options

- An option on `oauth()`, such as `labelCase: "insensitive"`, exact by default: rejected. Every CLI with handles or names as labels would need it, one that forgets it repeats `yt`'s failure, and a case-sensitive default protects only labels differing in case, which `ACCOUNT_AMBIGUOUS` already handles.
- `Intl.Collator` with `sensitivity: "accent"`: rejected. It depends on the ICU data and locale Node is built with, where NFC and `toLowerCase()` are the same everywhere.
- Preferring an exact match over one in another case: rejected. It adds a rule whose outcome depends on how the label was typed, and agentcli never picks between Accounts.
- Exit 3, not found, for `ACCOUNT_NOT_FOUND`: rejected. The Account may exist at the provider and only not be signed in here, and `FILE_NOT_FOUND` already makes a named thing missing a Usage Error.
- `ACCOUNT_NOT_FOUND` from `logout` too: rejected. It would make `logout` fail on an Account already signed out and on a damaged one it must clear.
