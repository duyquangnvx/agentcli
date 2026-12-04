---
status: accepted
---

# The Output Folder is in the working folder, with no fallback

A command that hands back an Output File writes it to `.<bin>/output/` in the call's working folder (`process.cwd()`, never a folder found by walking up), unless the caller names `--output-dir` or sets `AGENTCLI_OUTPUT_DIR`; a relative value counts from the working folder, as curl, gh and git treat a relative path. Under every agent's default sandbox, the working folder is the only place a CLI may write and the agent may read back ([duyquangnvx/issues#485](https://github.com/duyquangnvx/issues/issues/485)), so an agent can open the printed path. The folder holds a `.gitignore` of `*`, as pytest, mypy and venv do, so the user's own `.gitignore` is never edited and `.<bin>/` stays free for state a project may commit. A folder the caller names gets no `.gitignore` and no `.<bin>/`: it is theirs.

When the folder cannot be made or written, as under Codex's `read-only` mode, the call fails `OUTPUT_NOT_WRITABLE` (exit 5) before the command's work starts, a Dry Run included (ADR 0037), naming the folder and hinting `AGENTCLI_OUTPUT_DIR` and `--output-dir`. That check opens a file once, without the retries of ADR 0021: a refusal there is the sandbox's answer, not a file Windows holds for a moment. Only the final rename into place keeps those retries.

## Considered Options

- Fall back to `$TMPDIR` when the working folder is not writable: rejected. The agent's sandbox may let the CLI write there but not let the agent read it back, so the call would succeed with a path nobody can open.
- `$XDG_CACHE_HOME/<bin>/` or another folder under the home folder: rejected for the same reason, and the files would pile up out of sight.
- Find the project root by walking up to `.git`: rejected. The call's own folder is what the sandbox grants, and walking up can leave it.
- A `--output <file>` per call: rejected. kubectl and aws use `--output` for a format, and one call may save several files, so the caller names a folder.
