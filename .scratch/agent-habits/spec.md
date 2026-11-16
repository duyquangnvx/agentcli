# Meet agents' command-line habits

## Why

An agent types what works on gh, git, kubectl and npm. Running 31 such habits against `todo` found two that agentcli misreads without saying so, and several that fail with a hint that does not name the fix:

| Habit | Today |
| --- | --- |
| `todo add "Buy milk" --tags home,food` | exit 0, one tag `"home,food"`; `list --tag=home` then finds nothing |
| `todo add --json false` | exit 0, a todo titled `"false"` |
| `todo list --all false` | `UNEXPECTED_ARGUMENT`, hint "takes no positional arguments" |
| `--output json`, `--format json`, `-o json` | `UNKNOWN_FLAG`, no hint toward `--json` |
| `--force`, `-f` on a destructive command | `UNKNOWN_FLAG`, no hint toward `--yes` |
| `--per-page 5`, `-n 5` on a List Command | `UNKNOWN_FLAG`, no hint toward `--limit` |
| `todo help add` | `UNKNOWN_COMMAND` |

Swapping the tokenizer for `util.parseArgs` or `args-tokens` fixes none of these: both reject `--count -5`, which agentcli promises to read as a value, and `args-tokens` ignores unknown flags. The fixes belong in our Command Line module.

## Decisions

### Commas split an array flag

- A flag of an array field splits its value on commas and trims each item: `--tags home,food` and `--tags home --tags food` give the same input. Positional values and `--input` JSON are not split.
- An item that contains a comma is passed as a JSON array, `--tags '["a,b"]'`, which the parser already reads.
- Rendering keeps the round-trip: an array with an item containing a comma renders as one JSON array value, like an item that starts with `[` today.
- Recorded in an ADR: it changes what an existing call means, and a reader would wonder why a comma is not a plain character.

### A switch never takes the next argument

- A boolean flag, the command's own or global (wherever it is typed, and `-h` as `--help`), followed by the argument `true` or `false` is a usage error, `UNEXPECTED_ARGUMENT`, whose hint names the switch's own forms, e.g. "`--json` takes no value: write `--json`, or `--json=false`." This holds whether or not the command takes positionals.
- `--all=false` and `--no-all` keep working. A positional that is literally `true` or `false` goes before the switch or after `--`.

### Hints for the usual synonyms

When an unknown flag is one of these synonyms, the hint names the flag an agent most likely meant. A close spelling match still wins: it is named first and the synonym after it, and the note that piped output is already JSON is added only when `--json` is the sole suggestion.

| Typed | Hint names | Only when |
| --- | --- | --- |
| `--output`, `--format`, `-o` | `--json` (and that piped output is already JSON) | always |
| `--force`, `-f`, `--confirm` | `--yes` | the command is `destructive` |
| `--per-page`, `--page-size`, `--max`, `--count`, `-n` | `--limit` | the command is a List Command |

The table is one constant. These stay errors; no second spelling is accepted.

### `help <command>`

`cli help` prints root help and `cli help <path…>` prints that command's or group's help, as `cli <path…> --help` does. An unknown path fails as `UNKNOWN_COMMAND`, as today. Only the first name of the path reads as the alias, so `cli help help` fails as `UNKNOWN_COMMAND`. A CLI whose tree has its own top-level `help` keeps it, and the alias is off. Root help mentions both forms.

## Out of scope

- Accepting short flags or any synonym as a real flag.
- Splitting positional arrays.
