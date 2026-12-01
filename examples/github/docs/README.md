# gh-agent

`gh-agent` calls GitHub's API as the Operator, the person you work for, after they sign in through GitHub's device flow. `gh-agent update` upgrades the CLI and its Skill.

- Run `gh-agent --help` for the commands and `gh-agent <command> --help` for a command's flags. `gh-agent --schema` prints all of it as JSON Schema. Don't guess a flag; read it there.
- Piped, every command prints JSON on stdout. A failure prints nothing on stdout and ends stderr with a JSON Error Line whose `hint` says what to do next.
- Signing in takes two calls. The first `gh-agent auth login` returns `userCode` and `verificationUri`: tell the Operator to open the URL and enter the code, then run the `next.command` it ends with, which waits for their approval and returns `{"state":"signed-in"}`. If it returns `pending` again, pass on the codes it returns, which change when the old ones expire, and run `next.command` again.
- `LOGIN_DENIED` means the Operator refused at GitHub, and `LOGIN_CANCELLED` that the pending sign-in was cleared or replaced: tell them, and sign in again only if they ask.
- For a GitHub REST operation gh-agent has no command for, send it yourself: `gh-agent api post|patch|put <path> --data '<json>'` and `gh-agent api delete <path> --confirm <path>`. The path starts with `/`, such as `/repos/octocat/hello/issues`, and the call returns GitHub's response body, or `null` when it is empty (204). Put a long body in a file or pipe it as `{"data": <body>}` with `--input @file` or `--input -`. Run the call with `--dry-run` first to check the method, path and body; for `api delete` it hands back the call with `--confirm`.
- `gh-agent auth status` says whether it is signed in without calling GitHub. Check it before acting as the Operator.
- `TOKEN_REJECTED` means GitHub refused the token and a fresh one is stored: run the same call again. `AUTH_REQUIRED` means sign in again with the call its hint names.
- When GitHub refuses a call, the Error Line's `code` says why: `FORBIDDEN` (403) is a permission the account or the GitHub App lacks, so tell the Operator; `NOT_FOUND` (404) means nothing is at that path or the account cannot see it; `REJECTED` (409 or 422) means GitHub refused the request as it stands, so change it before trying again; `INVALID` means GitHub answered with something gh-agent cannot use.
- `RATE_LIMITED` means the account's GitHub rate limit is spent, and `UNAVAILABLE` that GitHub could not be reached or turned the call away (429, 5xx). Both are retryable: wait until `details.retryAt` when it is there, then run the same call again.
- `GITHUB_TOKEN`, when set, is sent instead of the stored sign-in.
- `gh-agent auth logout` clears the local sign-in.
