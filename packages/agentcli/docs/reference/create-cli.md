---
title: createCli
description: Assemble commands into a CLI, run it as a bin or in-process, record every run, and read its version, docs folder, changelog and env file.
type: reference
version: 0.3.x
prerequisites: [index]
related: [define-command, contract, test-a-cli]
---

# createCli

`createCli(config)` checks every command definition and returns a `Cli`. Use `cli.main()` as the bin's entry point, `cli.run(argv, options)` to call the CLI in-process from tests, `cli.schema()` to get what `--schema` prints, and `cli.info` for what every command gets as [`ctx.cli`](define-command.md#the-ctx), which [`setupLineOf` and `skillHeaderOf`](setup.md#other-exports) read. This page assumes the [setup](../index.md#install).

```ts
// cli.ts
import { createCli } from "@duyquangnvx/agentcli";
import { add, list, remove } from "./commands.ts";
import { deploy, status } from "./deploy.ts";

export const cli = createCli({
  name: "acme",
  description: "Manage Acme notes and deploys.",
  packageFrom: import.meta.url,
  commands: { add, list, remove, deploy: { start: deploy, status } },
});
```

```ts
// acme.ts, the file package.json's "bin" names
import { cli } from "./cli.ts";

await cli.main();
```

`acme deploy status d-42` calls `status`. `acme --help` lists every command by its Summary, the one-word ones first and then each group's under the group's name, and `acme deploy --help` lists the group's the same way; [ADR 0055](../../../../docs/adr/0055-help-lists-every-command-by-its-summary-and-wraps-only-on-a-tty.md) says why. On a terminal, help wraps at the terminal's width, at most 100 columns, with bold names and dim types and defaults; `NO_COLOR` turns the styling off and `FORCE_COLOR` turns it on when piped. Piped, help is plain and each row stays one line.

## Config

- **`name`**: the command a caller types. It starts every rendered Command Line and names the [config folder](#the-config-folder).
- **`commands`**: the Command Tree, a nested object of commands from [`defineCommand`](define-command.md). Every key is a command or group name, and each must be one lowercase kebab-case word. `help <command>` works like `<command> --help` unless the tree has its own `help` command. `output` and `errors` cannot name a top-level command or group, since `help output` and `help errors` open the Help Topics: the full [Contract](contract.md) of a call's output, and every exit code and Error Code, the framework's and each Resource's. A CLI with its own `help` command prints both topics in its root help instead.
- **`description`**: optional. One line of at most 80 characters, shown after the name and version in root help and in `--schema`.
- **`onRunEnd`**: optional. Called once at the end of every run; see [Recording runs](#recording-runs).
- **`registry`**: optional. The registry the CLI installs from, when it differs from `publishConfig.registry`, such as a mirror. Commands read it as `ctx.cli.registry`, which falls back to `publishConfig.registry`, then to `null` for the registry npm is configured with. [`setup` and `update`](setup.md) install from it, and the [`CLI_TOO_OLD`](define-command.md#ctxfetch) hint passes it to `npx`.
- **`version`** or **`packageFrom`**, exactly one of the two:
  - `version: "1.2.0"` sets the version directly.
  - `packageFrom: import.meta.url` reads `version` from the nearest `package.json` at or above that file, as Node finds a module's package, along with `publishConfig.registry` and the docs folder and changelog it declares. The same line works wherever the file sits, in source or in a bundle. It also takes an absolute path to a file or folder, as a test does for a scratch package; a relative path or a URL other than `file:` is an issue. A CLI that uses [`/setup`](setup.md) needs `packageFrom`.

`createCli` throws one `Error` that lists every issue it finds, under `Invalid command definitions:` and `Invalid package.json:`, so you can fix them all in one pass. It reports, among other things: a command without a `summary`, or one longer than 80 characters or on more than one line; a field or variable without `.describe()`; a name that is not camelCase, UPPER_SNAKE_CASE or kebab-case as required; a field that collides with a global flag; an Error Code the framework already uses, or one code declared with two Exit Classes; an example whose input does not survive its Command Line; and a misplaced `target`, `job` or `list`. A command whose definition cannot be compiled, as with a misplaced `target`, has its examples checked only once that is fixed, since they are checked against the input it is called with.

## The docs folder

`"agentcli": { "docs": "docs" }` in `package.json` declares one folder of Markdown that callers can read. The folder must exist inside the package, be shipped by `"files"`, and hold a `README.md`, the file a [Skill Header](setup.md#skillheaderof) sends agents to first, or `createCli` reports it.

- Root `--help` ends with `Docs: <absolute path>`, followed by one line per `.md` file directly in the folder, with the file's first heading.
- Root `--schema` adds `docs: { path, files: [{ path, title }] }`.
- `--version` prints `{ "version", "docs", "changelog", "latest", "upToDate" }` piped, with `docs` the absolute path, or `null` when no folder is declared. On a terminal it prints the version, then `docs <path>` on a second line when there is a folder. `latest` and `upToDate` say whether a newer version is out, from the [Update Check](setup.md#the-update-check) of a CLI that mounts `update`; both are `null` otherwise.
- `ctx.cli.docs` holds the absolute path.

Put the CLI's workflows and what to do on each error in `README.md`, and reference material, such as a file format or the meaning of a field, in the files it links. The Skill carries only the description and the Skill Header.

## The changelog

`"agentcli": { "changelog": "CHANGELOG.md" }` in `package.json` declares the file that says what changed in each version, in any format. Like the docs folder, it must exist inside the package and be shipped by `"files"`, or `createCli` reports it. npm ships `README.md` whatever `files` says, but not a changelog, so name it there.

- `--version` prints its absolute path as `changelog`, or `null` when none is declared. On a terminal it prints `changelog <path>` on the line after `docs`.
- `ctx.cli.changelog` holds the absolute path.
- [`update`](setup.md#update) prints the changelog of the version it installed, and the [Skill Header](setup.md#skillheaderof) tells agents when to read it.

## cli.main

`cli.main(argv = process.argv.slice(2))` runs one call against the real process. It writes stdout and stderr, then exits with the call's exit code. Never call it from a module that tests import.

- Output is JSON when stdout is not a terminal or `--json` is given. Otherwise it is text for a person.
- It reads the process environment, plus the [env file](#the-env-file).
- `--input -` reads piped stdin. When stdin is a terminal, it fails as `STDIN_IS_TTY` instead of waiting.
- SIGINT or SIGTERM aborts `ctx.signal`. A call that ends within 2 s keeps its own outcome. After that, its resources are disposed and it exits 130 (SIGINT) or 143 (SIGTERM). A second signal exits at once, as [Cancelling a call](contract.md#cancelling-a-call) describes.
- A reader that closes the pipe early, as `| head` does, does not crash the call.
- `ctx.fetch`, and the `fetch` of [`onRunEnd`](#recording-runs), go through the proxy that `HTTPS_PROXY` or `HTTP_PROXY` names, except for the hosts `NO_PROXY` lists, as curl, `gh` and `npm` do; a lowercase name wins over its uppercase one. These are read from the process environment, never the env file, and no command declares them, like `HOME` and `XDG_CONFIG_HOME`. It uses Node's `http.setGlobalProxyFromEnv` (Node 24.14 or later), applied at the first request, so a call that sends none, `--help` included, never reads them. Each proxy variable that is set, in either case, must be an `http:` or `https:` URL without control characters whose user name and password decode; any that is not fails that request as `ENV_INVALID` (exit 2), before the proxy is applied, naming only the invalid variables but never a value, which may hold a password. When Node still refuses variables that pass these checks, the error names every proxy variable that is set. On an older Node, a proxy variable is ignored with one warning on stderr, through the log of the run or of `onRunEnd`, whichever sends the first request, to set `NODE_USE_ENV_PROXY=1` or upgrade; when the caller sets `NODE_USE_ENV_PROXY=1`, Node applies the proxy itself and `main` leaves it alone, while any other value of it, `0` included, leaves the proxy to `main`. `cli.run` never applies a proxy.

## cli.run

`await cli.run(argv, options)` runs one call in-process without touching `process`, and returns `{ exitCode, stdout, stderr, data?, error?, next?, dryRun? }`. `data`, `error`, `next` and `dryRun` are the parsed JSON of stdout and of the Framework Line. They are set only in JSON mode, which is the default.

| Option | Default | What it does |
|---|---|---|
| `env` | `{}` | The environment the call sees. Nothing leaks in from `process.env`, the user's home folder included: with no `HOME`, a call that needs the [config folder](#the-config-folder) or a home folder fails `INTERNAL`. |
| `envFile` | unset | A path to an env file to read under `env`. When unset, no file is read, and hints do not name one. |
| `stdin` | unset | What `--input -` reads. When unset, `--input -` fails as `STDIN_IS_TTY`. |
| `isTTY` | `false` | `true` produces the text a person sees instead of JSON. |
| `columns` | unset, 80 | The terminal's width, which help wraps at under `isTTY: true`, at most 100. |
| `fetch` | global `fetch` | What `ctx.fetch` sends with. Pass a function to fake the server. |
| `resources` | `[]` | `[replace(resource, fake)]` swaps Resources for fakes. See [defineResource](define-resource.md#replace-in-tests). |
| `clock` | the system clock | `{ now(), sleep(ms, signal) }`. A fake clock makes a Job Command's wait finish instantly. |
| `signal` | never aborts | Cancels the call as `main` does on a signal. Abort it with `"SIGINT"` or `"SIGTERM"` as the reason. |
| `cwd` | `process.cwd()` | The working folder the call runs in. Every relative path of the call counts from it: `ctx.openFile(path)`, `--input @file`, `--output-dir` and `AGENTCLI_OUTPUT_DIR`, and the default [Output Folder](define-command.md#output-files) goes in it. |

```ts
import { cli } from "./cli.ts";

const { exitCode, data, error } = await cli.run(["remove", "3", "--confirm", "3"], {
  env: { NOTES_FILE: "/tmp/notes.json" },
});
```

[Test a CLI](../guides/test-a-cli.md) shows complete tests.

## Recording runs

`onRunEnd(run, ctx)` lets a CLI record every run, for example to learn where agents trip. It is called once per run: a parse failure, `--help`, `--schema`, `--version`, a run cancelled by SIGINT or SIGTERM, and a `cli.run` in a test included.

```ts
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createCli } from "@duyquangnvx/agentcli";
import { add, list, remove } from "./commands.ts";

export const cli = createCli({
  name: "acme",
  version: "1.2.0",
  commands: { add, list, remove },
  onRunEnd: async (run, ctx) => {
    await mkdir(ctx.configDir, { recursive: true });
    await appendFile(join(ctx.configDir, "runs.jsonl"), `${JSON.stringify(run)}\n`);
  },
});
```

`run` is frozen, and holds what the run did, never its args, input, stdout or data:

| Field | What it holds |
|---|---|
| `command` | The command's path without the CLI's name, such as `["deploy", "start"]`. `null` for group help, an unknown command, or a parse failure before a command resolved. |
| `outcome` | `{ kind: "ok" }`, or `{ kind: "error", code, exitCode, message }`. A cancelled run with no Error Line is `CANCELLED` with exit code 130 or 143. |
| `cliVersion` | The CLI's version. |
| `startedAt` | When the run started, in milliseconds since the Unix epoch, by the run's clock. |
| `durationMs` | How long the run took, up to the hook. |
| `dryRun` | `true` when `--dry-run` was parsed. |

An error's `message` can quote part of the input, such as an unknown flag's name. Decide whether to send it to your server.

`ctx` holds:

- **`fetch`**: `ctx.fetch` as commands get it, cancelled with `signal`. Await every request: one still running when the hook returns is cancelled, and a line says so.
- **`clock`**: the run's clock, the one `cli.run`'s `clock` option replaces, as an object of the hook's own.
- **`configDir`**: the [config folder](#the-config-folder), a place to keep the records until they are sent. Reading it throws when the call has no `HOME` and no absolute `XDG_CONFIG_HOME`, as under `cli.run` without them, and the hook ends with an `onRunEnd failed` line.
- **`signal`**: aborts when the hook settles or its time runs out, whichever comes first.
- **`log`**: writes a line to stderr.

The hook has no `env` and no Resources. Anything else it needs comes from the module that calls `createCli`.

The hook runs after the outcome is settled and the Resources are disposed, and before the output is printed. The run waits for it at most 2 s. A hook that throws or rejects, or that is still running after 2 s, is logged to stderr, as a failed `dispose` is, and never changes the exit code, the data, `next`, `dryRun` or the Error Line. The hook is trusted as a command is: an error thrown later from a callback of its own, such as an abort listener, is not caught, and ends the process as it would in a command. Its log lines and its failure come before the Framework Line, which stays last. The 2 s bound the wait, not synchronous work: a hook that blocks, such as a synchronous loop or file write, delays the output for as long as it blocks, and is logged as overrunning once it returns, or its promise settles, when it took longer than its time.

After SIGINT or SIGTERM, the hook does not lengthen the run: it gets only what is left of the grace the run already has, counted from the signal whether the command ended before or after it. A run that keeps its own outcome ends within 2 s of the signal; a run cancelled past that, which exits 130 or 143, within 4 s, the cancel grace then the disposes' shared grace. The hook starts once the Resources are disposed or that grace runs out, and gets what is left of it, at most 2 s. When nothing is left, it is not called, and `onRunEnd was not called: the shutdown grace had run out.` is logged, so such a run goes unrecorded. A CLI that passes `/testkit`'s `sigterm-grace` without a hook passes it with one. Storing runs and sending them in batches is up to the CLI: send them from the hook under its deadline, and keep the ones that fail in the config folder for the next run.

## cli.schema

`cli.schema()` returns the `CliDescription` that root `--schema` prints: `name`, `version`, `description`, `globalFlags`, the framework's `errors`, every command with its JSON Schemas, env, errors, examples and effect, and `docs` when a docs folder is declared.

## The config folder

`configDir({ name }, env)` returns the CLI's config folder. That is `$XDG_CONFIG_HOME/<name>` when `XDG_CONFIG_HOME` is an absolute path, else `$HOME/.config/<name>`: a relative value is ignored, as the [XDG Base Directory Specification](https://specifications.freedesktop.org/basedir-spec/latest/) requires, so that variable never ties the folder to the working folder. It counts a relative `HOME` from the process's working folder, as bash and git read it, and throws when `env` has neither an absolute `XDG_CONFIG_HOME` nor a `HOME`. `cli.main` always gives a call a `HOME`: the process's, else the user's home folder. `cli.run` gives it only the one in its `env`, so a call that needs the folder, such as auth's `login` or `setup`, fails `INTERNAL` without one, while a call that never opens it, such as one signed in through a token variable, runs. Within a call, the kernel first resolves a relative `HOME` against the call's working folder (`cli.run`'s `cwd`), so `ctx.env.HOME` is absolute and the env file, the token store, the setup record and the Update Check cache all start from the same home folder. See [ADR 0054](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0054-the-home-folder-falls-back-only-under-main.md). The env file, the [auth](auth.md) token store and the [setup](setup.md) record live there.

A command that keeps its own files there declares the variables `configDir` reads by spreading `ConfigDirEnv`:

```ts
import { ConfigDirEnv, configDir, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

export const where = defineCommand({
  summary: "Print the folder this CLI keeps its files in.",
  input: z.object({}),
  output: z.string(),
  env: ConfigDirEnv,
  run: (_input, ctx) => configDir(ctx.cli, ctx.env),
});
```

## The env file

Under `main()`, a command that declares `env` also reads `<config folder>/.env`, in the format of Node's `util.parseEnv`. The process environment wins, but an empty value in the process falls through to the file. The file never sets `HOME` or `XDG_CONFIG_HOME`, since it is found through them. A missing file is fine, as is a regular file where the config folder should be. A file that exists but cannot be read fails as `ENV_FILE_UNREADABLE` (exit 5). Root help names the file's path, and a `MISSING_ENV` hint names it too.

The env file is where an Operator puts settings and secrets once, so that an agent does not have to pass them on every call. A Target never comes from it.
