---
status: accepted
---

# A Grant is a Device Grant or a Loopback Grant

Amends [ADR 0026](0026-the-device-sign-in-is-a-device-grant.md), which kept the seam at the Device Grant until a second sign-in method existed, and lifts [ADR 0013](0013-sign-in-tokens-behind-a-resource.md)'s deferral of the browser flow. Google grants a device flow only `email`, `openid`, `profile`, `drive.appdata`, `drive.file`, `youtube` and `youtube.readonly`, so `yt`, which moderates comments (`youtube.force-ssl`) and reads YouTube Analytics, cannot sign in through a Device Grant. So `oauth({ grant })` takes a Grant, a union tagged by `kind`: a Device Grant, or a Loopback Grant, the Authorization Code grant with PKCE `S256` on a redirect to `http://127.0.0.1:<port>` (RFC 8252). The store, its lock, refresh, a rejected token, `logout` and `status` are shared; only how `login` shows the sign-in and waits for it differs. The package ships `rfc8252(...)` beside `rfc8628(...)`. It sends an installed app's client secret, which RFC 8252 §8.5 says is not confidential, as `client_secret_post`; `client_secret_basic` waits for a provider that needs it. It takes extra authorization parameters, so a caller passes Google's `access_type=offline` and `prompt=consent` and the kernel names no provider.

`login` keeps ADR 0013's two calls. The first spawns the CLI itself, `process.execPath` with `process.execArgv`, its entry and its own arguments, detached and with no stdio, as the listener; it listens on `127.0.0.1` on a port the OS picks, makes `state` and the PKCE verifier, and reports the authorization URL back over an IPC channel, which `login` stores with the flow's id and returns with `next`. The listener checks `state`, exchanges the code, runs `identify`, writes the Token Set, and records the outcome in the pending flow, which `next` reads and reports. The verifier never leaves the listener's memory. The listener exits on the first redirect with the right `state`, after 10 minutes, or once the store no longer holds its flow id, as after a `logout` or a newer `login`; a redirect with another `state` gets a 400 and the listener goes on waiting (RFC 8252 §8.9). ADR 0013's objections to the browser flow no longer hold: the agent has the URL at once, the browser opens only when stdin and stdout are a terminal, and the flow ends at its expiry.

There is no attempt to detect whether a browser is on the machine. A flow that expires while `next` waits fails `AUTH_TIMEOUT`, whose hint says the redirect must reach the machine running the CLI. The listener is told it is one by `AGENTCLI_LOOPBACK_FLOW`, which only `login` sets on the process it spawns, since the kernel has no hidden commands: the listener is `login` run again. Tests replace the spawn and the browser opener with an in-process listener through the `loopbackHost` Resource, and play the browser against a fake provider; one test spawns the real listener.

## Considered Options

- The listener's port bound by the first call and handed to the child: rejected, it needs socket passing over IPC for no gain, as the child can report its port.
- The pending flow polled for the port the listener writes: rejected, the first call would poll the store under its lock, on a clock tests fake.
- Keeping the verifier in the pending flow so `next` exchanges the code: rejected, the decision is that it never touches disk, and the listener would still have to hand `next` the code.
- One blocking `login` that waits for the redirect: rejected, as in ADR 0013.
- A hidden command in the kernel for the listener: rejected for now, the kernel has none, and `login` with a variable it owns needs no new public surface.
- Detecting a browser before starting: rejected, no check is reliable across a desktop, SSH and WSL; the expiry and its hint cover it.
