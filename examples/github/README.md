# gh-agent

An example CLI that signs in to GitHub with `@duyquangnvx/agentcli/auth` and calls the GitHub API with the token. It is a private package, never published. It runs from this repo with `pnpm example:github <command>`, or as its bin, `examples/github/gh-agent.ts`, which runs Node on the workspace's source.

- `gh-agent auth login`, `auth status` and `auth logout` come from `oauth()`, placed as [Sign in to an API](../../packages/agentcli/docs/how-to/sign-in-to-an-api.md) shows. GitHub's device flow needs no client secret. `gh-agent auth logout` clears the local sign-in.
- `gh-agent whoami` calls `GET https://api.github.com/user` and returns `{ login, id, name }`. A spent rate limit fails retryable (exit 4), whether GitHub answers 403 or 429.
- `GITHUB_TOKEN`, in the environment or in `~/.config/gh-agent/.env`, is sent instead of the stored sign-in.
- `gh-agent setup` and `gh-agent update` come from `@duyquangnvx/agentcli/setup`, beside the auth commands, as [Ship a CLI](../../packages/agentcli/docs/how-to/ship-a-cli.md) describes. Were it published, `npx -y gh-agent@latest setup` would install it globally with its Skill.

`GITHUB_APP_CLIENT_ID` in [github.ts](github.ts) is the Maintainer's GitHub App, with Device Flow and token expiration on. The tests run against a fake GitHub in [test/fake-github.ts](test/fake-github.ts) and never reach the network.
