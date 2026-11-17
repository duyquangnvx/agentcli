# 02: Browser sign-in by default on a machine with a display

Status: ready-for-agent

**What to build:** `login` picks the browser flow (PKCE on a loopback listener, through `cli-auth`) when the machine has a display, the device flow over SSH, without a display or with `--device`, and falls back to the device flow when the browser does not open. The how-to "Sign a person in". ADR 0013 moves to `accepted`. See `../spec.md`.

**Blocked by:** 01

- [ ] With a fake opener and fake server, `login` completes the browser flow and returns `signed-in`
- [ ] With `SSH_CONNECTION` set, or `--device`, it returns `pending` from the device flow
- [ ] An opener that fails falls back to the device flow
- [ ] No answer within `BROWSER_LOGIN_TIMEOUT_S` fails with a hint naming `--device`
- [ ] The how-to's commands pass `checkDocs`
