# Where an agent's sandbox lets a CLI write and read

Researched 2026-12-04 for agentcli picking a default folder for output files: the agent runs the CLI through its shell tool, the CLI writes a file, and the agent must then read it back with its file-read tool or with shell.

Sources are official docs and the agents' own source at these commits (read, never run):

- `openai/codex` at `f5089a5a`
- `google-gemini/gemini-cli` at `d2d10b90`
- `anthropic-experimental/sandbox-runtime` (the library behind Claude Code's sandbox) at `0bbebed0`

Cursor and GitHub Copilot CLI are closed source; their rows rest on docs only. "Not confirmed" marks what no primary source states.

## The short answer

- **Two agents sandbox shell commands by default.** Codex CLI does in a trusted Git folder. Cursor does in its Auto-review mode, though its docs don't say whether that mode is the default. Claude Code, Gemini CLI and Copilot CLI ship with the sandbox off. Without a sandbox, a child process can write wherever the user can.
- **Only the working folder works under every agent's sandbox.** A child process may write there, and every agent's file-read tool reads it without asking. Agent-owned dot-folders in it are write-protected. The one exception is Codex in `read-only` mode, its default outside a Git folder or before the folder is trusted, where a child can write nowhere.
- **`$TMPDIR`, as the child process sees it, is the next most widely writable location**, with two problems. First, several agents point `$TMPDIR` at a folder of their own, so its value differs from the user's. Second, file-read tools treat it unevenly: Gemini CLI's `read_file` refuses it, and Claude Code and Cursor (Workspace mode) ask before reading outside the workspace.
- **`~/.cache`, `~/.local/state` and `~/.config` are not writable by default under Claude Code's or Codex's sandbox.** A CLI writing there gets `EPERM` on macOS and `EROFS` on Linux, which matches the `EPERM` zp-data saw.

## Per agent

Legend: **W** = a child process may write by default, with the sandbox on. **R-tool** = the agent's built-in file-read tool reads it without a prompt. **R-sh** = the agent can `cat` it from its shell. Under the sandbox, reads are broad for every agent, so R-sh is "yes" unless noted.

### Claude Code

The sandbox is **off by default**; `/sandbox` or `sandbox.enabled: true` turns it on ([sandboxing](https://code.claude.com/docs/en/sandboxing)). With it off, shell commands run with the user's full access, gated only by permission prompts.

| Location | W (sandbox on) | R-tool | R-sh |
| --- | --- | --- | --- |
| Working folder (and `--add-dir` / `additionalDirectories`) | yes, except protected paths: `.claude/*` settings, skills, agents, hooks, `.mcp.json`, `.git/hooks`, `.git/config`, `.vscode`, `.idea`, shell rc files | yes | yes |
| `$TMPDIR` as the child sees it = per-user temp folder `/tmp/claude-{uid}/` (macOS) or `os.tmpdir()/claude-{uid}/` (Linux) | yes | not documented; outside the working folders a Read asks in the default mode (see below) | yes |
| `/tmp` (other than the folder above), the macOS per-user `/var/folders/.../T` | no | asks | yes |
| `~/.cache`, `~/.local/state`, `~/.config` | no | asks | yes |

Evidence:

- **Default write set.** Docs: "By default, commands inside the sandbox can write to the working directory, a per-user temp directory, and any directories you've added", and "Claude Code sets `$TMPDIR` to this directory for sandboxed commands" ([sandboxing](https://code.claude.com/docs/en/sandboxing)). The library's own list is `SANDBOX_OWN_WRITE_PATHS` (`/tmp/claude`, `/private/tmp/claude`, stdio devices) plus `~/.npm/_logs` and `~/.claude/debug` (`sandbox-runtime/src/sandbox/sandbox-utils.ts:584-604`). It sets `TMPDIR` from `CLAUDE_CODE_TMPDIR` (`sandbox-utils.ts:794-806`).
- **Where the temp folder is.** `CLAUDE_CODE_TMPDIR`: "Claude Code appends `/claude-{uid}/` to this path on Unix … Default: `/tmp` on macOS, `os.tmpdir()` on Linux" ([env-vars](https://code.claude.com/docs/en/env-vars)).
- **Protected paths.** See the "Protected paths" section of [sandboxing](https://code.claude.com/docs/en/sandboxing). They stay write-denied even under an `allowWrite`.
- **Reads.** Shell commands read "the entire computer, except certain denied directories" ([sandboxing](https://code.claude.com/docs/en/sandboxing)). The Read tool is not under the sandbox and follows permission rules instead. Read-only tools need no approval "within the working directory and additional directories" ([permissions](https://code.claude.com/docs/en/permissions)), so reads elsewhere ask in the default mode. `permissions.blockReadsOutsideWorkingDirectories` turns those asks into refusals in every mode, including `bypassPermissions`.
- **Whether the Read tool asks for `/tmp/claude-{uid}`: not confirmed.** No doc says so. In this research session, the harness described its scratchpad under `/private/tmp/claude-501/` as usable "generally … without permission prompts".
- **Refused write.** `touch ~/sandbox-probe` "Fails with `Operation not permitted` on macOS, or `Read-only file system` on Linux and WSL2" ([sandboxing](https://code.claude.com/docs/en/sandboxing)), that is, `EPERM` and `EROFS`.
- **Platform mechanics.** macOS uses Seatbelt: `allow file-write*` for write roots, then `deny file-write*` for protected paths (`macos-sandbox-utils.ts:996`, `:1018`). Linux and WSL2 use bubblewrap: `--ro-bind / /`, then `--bind` for each writable root (`linux-sandbox-utils.ts:2436`, `:2500`). Native Windows runs commands unsandboxed.
- **Permission modes.** The mode changes who approves a retry outside the sandbox (`dangerouslyDisableSandbox`). `bypassPermissions` retries without a prompt, `dontAsk` denies the retry, and `allowUnsandboxedCommands: false` removes the retry ([sandboxing](https://code.claude.com/docs/en/sandboxing)). The mode does not change the write set.
- **Configurable.** `sandbox.filesystem.allowWrite`, `denyWrite`, `denyRead`, `allowRead`, `excludedCommands`, and `filesystem.disabled`; project settings cannot set `filesystem.disabled`.

### OpenAI Codex CLI

The default depends on the folder. "Version-controlled folders: `Auto` (workspace write + on-request approvals). Non-version-controlled folders: `read-only`". Codex may also start read-only until the user trusts the folder ([agent approvals & security](https://developers.openai.com/codex/agent-approvals-security), now served from learn.chatgpt.com).

| Location | W (`workspace-write`, the default in a trusted repo) | W (`read-only`) | R (shell; Codex reads through its shell) |
| --- | --- | --- | --- |
| Working folder | yes, except `.git` (and a resolved `gitdir`), `.agents`, `.codex`, `.aws` | no | yes |
| `/tmp` (Unix, if it exists) | yes | no | yes |
| `$TMPDIR` (whatever the parent's env holds; per-user `/var/folders/.../T` on macOS, often unset on Linux) | yes | no | yes |
| `~/.cache`, `~/.local/state`, `~/.config` | no | no | yes |

Evidence:

- **Default write set.** `SandboxPolicy::WorkspaceWrite::get_writable_roots_with_cwd` always adds the cwd, adds `/tmp` on Unix unless `exclude_slash_tmp`, and adds `$TMPDIR` unless `exclude_tmpdir_env_var` (`codex-rs/protocol/src/protocol.rs:1297-1320`, `:1444-1510`). Docs: "The workspace includes the current directory and temporary directories like `/tmp`" ([agent approvals & security](https://developers.openai.com/codex/agent-approvals-security)). The newer permission profiles say the same: built-in `:workspace` "allows writes inside the active workspace roots and system temp directories", with the `:tmpdir` and `:slash_tmp` path tokens ([permissions](https://developers.openai.com/codex/permissions)).
- **Protected paths.** `.git`, `.agents`, `.codex` and `.aws` under a writable root are read-only, recursively ([agent approvals & security](https://developers.openai.com/codex/agent-approvals-security), "Protected paths in writable roots").
- **Reads.** `has_full_disk_read_access` returns `true` for every legacy policy (`protocol.rs:1419-1421`). The built-in tools are `exec_command` and `apply_patch` (`codex-rs/core/src/tools/handlers/shell_spec.rs:75`, `apply_patch_spec.rs:19`), so the agent reads files through its shell. Read restrictions exist only if a permission profile configures them, for example a `deny` glob for `.env` ([permissions](https://developers.openai.com/codex/permissions)).
- **Refused write.** macOS uses Seatbelt (`sandbox-exec -p <profile>`), giving `EPERM` ("Operation not permitted"). Linux uses "`bwrap` plus `seccomp` by default" ([agent approvals & security](https://developers.openai.com/codex/agent-approvals-security)), mounting `--ro-bind / /` and then `--bind` for each writable root (`codex-rs/linux-sandbox/src/bwrap.rs:379-395`), giving `EROFS`. Legacy Landlock is behind a hidden `--use-legacy-landlock` flag (`linux_run_main.rs:90-92`). Codex's own tests treat "permission denied", "operation not permitted" or "read-only file system" as a sandbox denial (`codex-rs/core/tests/suite/tools.rs:732-734`).
- **Approval modes.** With `on-request`, the agent may ask to rerun a command outside the sandbox. The approval mode does not change the writable roots.
- **Configurable.** `sandbox_workspace_write.writable_roots`, `exclude_tmpdir_env_var`, `exclude_slash_tmp`, `--sandbox`, and `[permissions.<name>]` profiles ([sandboxing](https://developers.openai.com/codex/sandboxing)).

### Gemini CLI

The sandbox is **off by default**. The `sandbox` setting defaults to `undefined` (`packages/cli/src/config/settingsSchema.ts:1575-1580`); `-s`, `GEMINI_SANDBOX` or `tools.sandbox` turns it on ([sandbox docs](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/sandbox.md)). When on, it has three shapes:

1. **macOS Seatbelt** wraps the whole CLI process. The default profile is `permissive-open`.
2. **Docker, Podman, gVisor or LXC** run the whole CLI in a container. Only the project folder is mounted by default.
3. **Tool sandboxing** (`security.toolSandboxing`, default `false`, `settingsSchema.ts:1853-1858`) sandboxes each tool call. On Linux it uses bwrap.

| Location | W (Seatbelt `permissive-open`) | W (container) | W (tool sandboxing, Linux) | R-tool (`read_file`) | R-sh |
| --- | --- | --- | --- | --- | --- |
| Project folder (and `--include-directories`, up to 5) | yes | yes (mounted) | yes, if the policy grants workspace write | yes | yes |
| `$TMPDIR` as the child sees it = a fresh `gemini-sandbox-XXXX` under the host `os.tmpdir()` (Seatbelt) | yes | container-internal, not confirmed | — | **no** | yes |
| `/tmp` | no, except through `$TMPDIR` | container's own `/tmp` | a private `tmpfs`, gone after the command | **no** | only inside the same sandbox |
| macOS user cache folder (`getconf DARWIN_USER_CACHE_DIR`), `~/.cache`, `~/.npm` | yes | no | not confirmed | **no** | yes |
| `~/.local/state`, `~/.config` | no | no | no | **no** | yes |
| Project temp folder `~/.gemini/tmp/<project>` | **no** (`~/.gemini` is write-denied) | not confirmed | not confirmed | yes | yes |

Evidence:

- **Seatbelt write set.** `TARGET_DIR`, `TMP_DIR`, `CACHE_DIR`, `~/.npm`, `~/.cache` and `INCLUDE_DIR_0..4` (`packages/cli/src/utils/sandbox-macos-permissive-open.sb:72-89`). `~/.gemini` and credential files are denied (`:193-199`). `TMP_DIR` is a fresh `mkdtemp(os.tmpdir()/gemini-sandbox-)` and `CACHE_DIR` comes from `getconf DARWIN_USER_CACHE_DIR` (`packages/cli/src/utils/sandbox.ts:269-299`); `TMPDIR` is set to `TMP_DIR` (`sandbox.ts:382`, `:394`). The docs call `permissive-open` the default profile, one that "confines writes to the project directory while allowing broad file reads" ([sandbox docs](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/sandbox.md)).
- **Tool sandbox on Linux.** `--ro-bind / /`, then `--tmpfs /tmp` ("an isolated, writable /tmp directory"), then the workspace bound read-write or read-only depending on policy (`packages/core/src/sandbox/linux/bwrapArgsBuilder.ts:55-85`). A refused write gives `EROFS`, and a file a command writes to `/tmp` is invisible after that command exits.
- **`read_file` is limited with or without a sandbox.** `Config.validatePathAccess` allows the workspace directories, read-only paths the user approved, and the project temp folder. Anything else returns "Path not in workspace" (`packages/core/src/config/config.ts:3400-3460`, `:3332-3375`). The project temp folder is `~/.gemini/tmp/<project-id>` (`packages/core/src/config/storage.ts:24`, `:195-197`, `:230-234`).
- **Sandbox expansion.** When a sandboxed command fails on a permission restriction, Gemini CLI can show a "Sandbox Expansion Request" to rerun it with more access ([sandbox docs](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/sandbox.md), "Sandbox expansion").

### Cursor (agent in the Agents Window and the legacy `cursor-agent` CLI)

The current docs at cursor.com brand the agent "Grok Build". Run modes are Auto-review (sandbox for shell), Allowlist (sandbox optional) and Run Everything (no sandbox). **Which mode is the default: not confirmed.** The docs recommend Auto-review but do not name a default ([run modes](https://cursor.com/docs/agent/security/run-modes)).

| Location | W (sandboxed, Read access = System, the default) | W (Read access = Workspace) | R-tool | R-sh |
| --- | --- | --- | --- | --- |
| Workspace | yes, except `.git/config`, `.git/hooks`, `.vscode`, `.cursorignore`, Cursor config | yes | yes | yes |
| `/tmp` and platform temp folders (`$TMPDIR`) | yes | no; `$TMPDIR` points at a private, persistent `cursor-sandbox-<workspace>/tmp` instead (`/tmp` too with Linux `privateTmp`) | System: yes. Workspace: asks unless on the Read Allowlist | System: yes. Workspace: only the private folder and allowlisted paths |
| `~/.cache`, `~/.local/state`, `~/.config` | not confirmed (not listed) | not confirmed | System: yes | System: yes |

Evidence:

- **Write defaults and temp files.** See the default sandbox behavior table and the "Read access" section of [run modes](https://cursor.com/docs/agent/security/run-modes). `disableTmpWrite`, `privateTmp`, `additionalReadwritePaths` and `readBoundary` (default `"system"`) are in the [sandbox.json reference](https://cursor.com/docs/reference/sandbox).
- **Mechanism.** macOS uses Seatbelt via `sandbox-exec`. Linux uses Landlock (kernel 6.2+) plus seccomp, with a bubblewrap fallback (`CURSOR_SANDBOX_LANDLOCK_STATUS`). Without either, Cursor falls back to asking before each command ([run modes](https://cursor.com/docs/agent/security/run-modes)).
- **Refused write: not documented.** Seatbelt gives `EPERM` and bubblewrap `EROFS`, as for the agents above. A Landlock denial is `EACCES` by kernel behavior, which this research did not confirm against a primary source. A failed sandboxed command "on a sandbox restriction, such as a permission error" can be rerun outside the sandbox after the classifier reviews it.

### GitHub Copilot CLI (and the cloud agent)

Local sandboxing is **off by default**: `/sandbox enable`, `--sandbox` or `sandbox.enabled` turns it on ([using local sandboxing](https://docs.github.com/en/copilot/how-tos/cloud-and-local-sandboxes/using-local-sandboxing)). Separately, a software **path gate** is always on. "By default, file access is limited to the current working directory and its subdirectories, and the system temporary directory". `--disallow-temp-dir` removes the temp folder and `--allow-all-paths` / `--yolo` removes the gate ([CLI command reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference)).

| Location | W (path gate, sandbox off) | W (sandbox on) | R-tool | R-sh |
| --- | --- | --- | --- | --- |
| Working folder | yes | yes; in a Git repo, `.git` is writable and the repo above cwd is read-only | yes | yes |
| System temp folder (`$TMPDIR` / `/tmp`) | yes | yes ("temporary folders") | yes | yes |
| `~/.cache` and similar package caches | outside the gate: asks | "selected" npm and build caches writable, others read-only | asks | asks under the gate |
| `~/.local/state`, `~/.config` | asks | no ("does not grant access to your entire home directory") | asks | asks |

Evidence:

- **Sandbox defaults.** "sandboxed commands and tools can write within your current working directory and temporary folders … some build and package caches are writable. This does not grant access to your entire home directory" ([using local sandboxing](https://docs.github.com/en/copilot/how-tos/cloud-and-local-sandboxes/using-local-sandboxing)).
- **File tools check the same policy, but in software.** Built-in file tools "check the same filesystem policy before reading or writing a file … a software-only safeguard" ([understanding local sandboxing](https://docs.github.com/en/copilot/concepts/agents/copilot-cli/understanding-local-sandboxing)).
- **Mechanism.** Linux requires `bwrap` ≥ 0.5.0 and `slirp4netns`. Windows requires 11 25H2 and the ProcessContainer backend. **The macOS mechanism is not stated** on the pages read. When the sandbox blocks a command, Copilot can offer a one-command bypass. **The errno of a refused write is not documented.**
- **Cloud agent.** It runs in a GitHub Actions runner, a cloud sandbox or a remote environment ([about the cloud agent](https://docs.github.com/en/copilot/concepts/agents/cloud-agent/about-cloud-agent)). The pages read describe network firewalls for it, not filesystem write limits inside the environment, so the write set there is not confirmed. The agent and the CLI share one machine, which suggests no split between where a CLI writes and where the agent reads.

## Defaults vs configurable

| Agent | Sandbox on by default? | Default write set (sandbox on) | Main knobs |
| --- | --- | --- | --- |
| Claude Code | no | working folders + `/tmp/claude-{uid}` (as `$TMPDIR`) | `sandbox.filesystem.allowWrite`/`denyWrite`, `--add-dir`, `CLAUDE_CODE_TMPDIR`, `excludedCommands` |
| Codex CLI | yes in a trusted Git folder (`workspace-write`); else `read-only` | cwd + `/tmp` + `$TMPDIR` | `writable_roots`, `exclude_slash_tmp`, `exclude_tmpdir_env_var`, permission profiles |
| Gemini CLI | no | Seatbelt: project + session `$TMPDIR` + macOS cache folder + `~/.cache` + `~/.npm`; container: project only | profile choice, `--include-directories`, `SANDBOX_MOUNTS`, `toolSandboxing` |
| Cursor | Auto-review sandboxes shell; default mode not confirmed | workspace + `/tmp` and platform temp (System), or workspace + private `$TMPDIR` (Workspace) | `sandbox.json`: `additionalReadwritePaths`, `disableTmpWrite`, `readBoundary`, `privateTmp` |
| Copilot CLI | no (path gate always on) | cwd (+ `.git`) + temp folders + selected caches | `--add-dir`, `--disallow-temp-dir`, `sandbox.userPolicy.filesystem.readwritePaths` |

## Writable and readable under every default

How each candidate location fares across the five agents, with each one's sandbox turned on at its documented defaults:

| Location | Child writes | File-read tool reads without asking | Shell reads |
| --- | --- | --- | --- |
| Working folder, outside agent-owned dot-folders (`.git`, `.claude`, `.codex`, `.agents`, `.cursor`, `.vscode`, `.gemini` and similar) | all five, except Codex in `read-only` (its default outside a Git folder or before the folder is trusted), where no location is writable | all five | all five |
| `$TMPDIR` as the child sees it | all five; Gemini's tool sandbox on Linux keeps only `/tmp`, as a private tmpfs, which is not confirmed to hold for `$TMPDIR` | **no**: Gemini `read_file` refuses it, Claude Code asks (not confirmed for its own temp folder), Cursor asks in Workspace mode | all five, within the same session; in Cursor Workspace mode only the private folder |
| `/tmp` directly | no under Claude Code's or Gemini's Seatbelt sandbox | no (same as above) | yes where written |
| `~/.cache`, `~/.local/state`, `~/.config` | no under Claude Code's or Codex's sandbox | no for Gemini and Copilot; asks in Claude Code | yes |

Facts the choice has to account for:

- Whether the agent's file-read tool can open a file without a prompt depends on the file being inside the working folder, for Claude Code, Gemini CLI, Copilot CLI and Cursor's Workspace mode.
- `$TMPDIR` is rewritten by Claude Code (`/tmp/claude-{uid}`), Gemini's Seatbelt mode (`gemini-sandbox-XXXX`) and Cursor's Workspace mode (`cursor-sandbox-<workspace>/tmp`). A path the CLI builds from `$TMPDIR` is therefore valid, but only the absolute path printed by the CLI tells the agent where it is.
- Codex write-protects `<cwd>/.agents` when it exists as a directory. A folder named after the CLI does not collide with any agent's protected list in the sources read; Cursor's "sensitive Grok Build config files" list is not enumerated.
- A refused write is `EPERM` on macOS (Seatbelt, all agents that use it) and `EROFS` on Linux bubblewrap (Claude Code, Codex, Gemini tool sandbox). Landlock (Cursor on Linux) is expected to give `EACCES` (not confirmed here). Copilot's errno is not documented.
