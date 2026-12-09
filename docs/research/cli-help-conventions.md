# How CLI frameworks lay out help

No formal standard fixes the layout of help: POSIX and the GNU Coding Standards cover the usage synopsis and that `--help` prints to stdout and exits 0. The frameworks below agree closely enough to form a de facto convention. Read 2026-12-08.

## Summary and description

Each framework keeps a short text for lists of commands apart from the long text of a command's own help.

- cobra: "Short is the short description shown in the 'help' output"; "Long is the long message shown in the 'help <this-command>' output". [pkg.go.dev/github.com/spf13/cobra](https://pkg.go.dev/github.com/spf13/cobra)
- clap: `long_about` "Sets the program's description for the long help (`--help`). If not set, `Command::about` will be used for long help in addition to short help (`-h`)." [docs.rs/clap Command](https://docs.rs/clap/latest/clap/struct.Command.html)
- oclif: `static summary = 'A brief overview of your command.'` beside `static description = 'An in-depth description of the command.'` [oclif.io/docs/commands](https://oclif.io/docs/commands)
- click: short help is "by default, it's the first sentence of the docstring. If too long, then it will ellipsize what cannot be fit on a single line with `...`", overridden by `short_help`. [click documentation](https://click.palletsprojects.com/en/stable/documentation/)

## What the root lists

The root lists its direct children, not every leaf.

- cobra groups children under headings with `GroupID` and `AddGroup` ("The group id under which this subcommand is grouped in the 'help' output of its parent"); `gh --help` shows them as CORE COMMANDS, GITHUB ACTIONS COMMANDS and so on.
- oclif lists topics; a topic's description defaults to that of its first command and can be set in `package.json`. `help --nested-commands` includes all nested commands. [oclif.io/docs/topics](https://oclif.io/docs/topics), [oclif/plugin-help](https://github.com/oclif/plugin-help)

## Help topics

cobra shows commands that are not runnable and have no runnable children under "additional help topics" (`IsAdditionalHelpTopicCommand`). `gh` uses them for `help environment`, `help exit-codes` and `help formatting`.

## Width

- clap, with `wrap_help`: `term_width` "Defaults to current terminal width … If current width cannot be determined, the default is 100"; `0` keeps the source formatting; `max_term_width` caps the terminal's width (100 under `unstable-v5`).
- click "rewraps the text based on the width of the terminal to a maximum of 80 characters by default", changed with `max_content_width`.
- cobra does not wrap.

So clap and click wrap even when stdout is not a terminal; cobra never does.

## Style and `-h`

From [clig.dev](https://clig.dev/):

- "Display concise help text by default." "Display extensive help text when asked."
- "Show full help when `-h` and `--help` are passed." "Don't overload `-h`." (clap is the exception: `-h` short, `--help` long.)
- "Bold headings make it much easier to scan", done "in a terminal-independent way".
- "Disable color if your program is not in a terminal or the user requested it", including when "the `NO_COLOR` environment variable is set and it is not empty"; `FORCE_COLOR` enables it past the detection.
- "Human-readable output is paramount", and whether output is read by a human is "whether or not it's a TTY". `COLUMNS` serves "output that's dependent on screen size (e.g. tables)".
