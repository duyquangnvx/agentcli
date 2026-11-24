# 05: Who can read the token store on Windows

Status: needs-triage

**What to build:** See `../spec.md` (`/auth`: who can read the store on Windows).

1. In the `/auth` reference under `packages/agentcli/docs/`, state the following:
   - on Windows, the store's `0600`/`0700` modes have no effect;
   - the user profile's ACL decides who can read it: by default the user, SYSTEM and Administrators;
   - an `XDG_CONFIG_HOME` outside the profile inherits that folder's ACL.
2. Add one sentence on this to ADR 0013's consequences.
3. Keep the mode tests skipped on win32 for good. Point each skip at the reference instead of `.scratch/windows/`.

## Evidence (2026-11-24, Windows 11)

Windows reports every file as `0666` (`expected 438 to be 384`).

- [x] Reference and ADR 0013 updated
- [x] No auth test skip points at `.scratch/windows/`
- [x] An `## Unreleased` line in CHANGELOG

## Comments

- "an auth/ that is a symlink ... and its target keeps its mode" failed on Windows only on its mode assertion, so it is split: the symlink behaviour runs on every platform, and the target's mode is a `testWithFileModes` test of its own.
