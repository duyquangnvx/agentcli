---
name: gh-agent
description: "Sign in to GitHub and see the signed-in account with the `gh-agent` CLI: `gh-agent auth login` through GitHub's device flow, `gh-agent whoami`, `gh-agent auth status` and `gh-agent auth logout`. Use whenever the user asks to sign gh-agent in to GitHub, check which GitHub account it uses, or sign it out."
---

# gh-agent

`gh-agent` calls GitHub's API as the Operator, the person you work for, after they sign in through GitHub's device flow. When `gh-agent` is not installed, `npx -y gh-agent@latest setup` installs it and this Skill; `gh-agent update` upgrades both.

- Run `gh-agent --help` for the commands and `gh-agent <command> --help` for a command's flags. `gh-agent --schema` prints all of it as JSON Schema. Don't guess a flag; read it there.
- Piped, every command prints JSON on stdout. A failure prints nothing on stdout and ends stderr with a JSON Error Line whose `hint` says what to do next.
- Signing in takes two calls. The first `gh-agent auth login` returns `userCode` and `verificationUri`: tell the Operator to open the URL and enter the code, then run the `next.command` it ends with, which waits for their approval and returns `{"state":"signed-in"}`. If it returns `pending` again, pass on the codes it returns, which change when the old ones expire, and run `next.command` again.
- `LOGIN_DENIED` means the Operator refused at GitHub: tell them, and sign in again only if they ask.
- `gh-agent auth status` says whether it is signed in without calling GitHub. Check it before acting as the Operator.
- `TOKEN_REJECTED` means GitHub refused the token and a fresh one is stored: run the same call again. `AUTH_REQUIRED` means sign in again with the call its hint names.
- `GITHUB_TOKEN`, when set, is sent instead of the stored sign-in.
- `gh-agent auth logout` clears the local sign-in.
