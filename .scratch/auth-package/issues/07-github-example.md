# 07: An example CLI that signs in to GitHub

Status: resolved

Built by 4ba4a1e.

**Why:** The 1.0 gate needs a CLI that signs in with a real OAuth provider ([v1 spec](../../v1/spec.md), Gate), and [sign-in issue 06](../../sign-in/issues/06-check-a-real-provider.md) checks one. GitHub's device flow needs no client secret and anyone can register a GitHub App, so it is that provider.

**What to build:** `examples/github`, a private workspace package beside `examples/todo`, bin `gh-agent`, built on the kernel and `@duyquangnvx/agentcli-auth`:

- `oauth({ clientId, metadata, tokenEnv: "GITHUB_TOKEN" })` with GitHub's endpoints: `deviceAuthorizationEndpoint` `https://github.com/login/device/code`, `tokenEndpoint` `https://github.com/login/oauth/access_token`, no `revocationEndpoint` (GitHub has no RFC 7009 endpoint, so `logout` only clears). `clientId` is a constant in the code: a device-flow client ID is public by design. Until the Maintainer registers the GitHub App, it is a placeholder the tests never send to GitHub.
- `login`, `logout`, `status` placed as the how-to shows, and `whoami`, a read using `auth` that calls `GET https://api.github.com/user` with `Authorization: Bearer`, `Accept: application/vnd.github+json` and `X-GitHub-Api-Version: 2022-11-28`, returning `{ login, id, name }`; a 401 throws `await ctx.auth.rejected(token)`.
- A Skill under `skills/gh-agent` and its test suite run against the fake server's GitHub mode (issue 06): login, whoami, refresh of an 8-hour token, logout. The spawned binary passes `checkConformance` with no `skip`, as the auth fixture does.
- `pnpm example:github <command>` runs it on the kernel's source, as `pnpm example` runs `todo`; AGENTS.md's Commands and Verify say so.

**Blocked by:** 06

- [x] The suite and `checkConformance` pass with no network
- [x] `pnpm check` passes
