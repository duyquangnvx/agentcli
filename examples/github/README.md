# gh-agent

An example CLI that signs in to GitHub with `@duyquangnvx/agentcli/auth` and calls the GitHub API with the token. It is a private package, never published. It runs from this repo with `pnpm example:github <command>`, or as its bin, `examples/github/gh-agent.ts`, which runs Node on the workspace's source.

- `gh-agent auth login`, `auth status` and `auth logout` come from `oauth()`, placed as [auth](../../packages/agentcli/docs/reference/auth.md) shows. GitHub's device flow needs no client secret. `gh-agent auth logout` clears the local sign-in.
- `github` in [github.ts](github.ts) is a Resource for GitHub's REST API that uses `auth`. Its client, from [http-api.ts](http-api.ts), sends a method and a path with an optional query and JSON body, and returns the body parsed by an output schema. A 401 goes through `auth`; 403 fails `FORBIDDEN`, 404 `NOT_FOUND`, 409 and 422 `REJECTED`, and a body the schema rejects or that is not JSON `INVALID`. GitHub's quirk, a 403 with `x-ratelimit-remaining: 0`, fails `RATE_LIMITED` with `retryAt` from `x-ratelimit-reset`. 429 and 5xx never reach the client: `ctx.fetch` fails them `UNAVAILABLE` (or `UNANSWERED` for a write).
- `gh-agent whoami` calls `GET /user` through `github` and returns `{ login, id, name }`.
- `gh-agent api get <path> [--query key=value,…]` is a [Passthrough Command](../../GLOSSARY.md): a read that sends `GET` to any path on GitHub's API through `github` and returns the body, whatever its shape, as `z.unknown()`. It is not a List Command; the caller pages with GitHub's `per_page` and `page`. Its input refuses a path whose URL leaves `https://api.github.com`, such as `//host/…` or `/\host/…`, so the token goes nowhere else.
- `GITHUB_TOKEN`, in the environment or in `~/.config/gh-agent/.env`, is sent instead of the stored sign-in.
- `gh-agent setup` and `gh-agent update` come from `@duyquangnvx/agentcli/setup`, beside the auth commands, as [Ship a CLI](../../packages/agentcli/docs/guides/ship-a-cli.md) describes. Were it published, `npx -y gh-agent@latest setup` would install it globally with its Skill.

`GITHUB_APP_CLIENT_ID` in [github.ts](github.ts) is the Maintainer's GitHub App, with Device Flow and token expiration on. The tests run against a fake GitHub in [test/fake-github.ts](test/fake-github.ts) and never reach the network.
