import type { ShellCall } from "./suite.ts";

/** One call of a CLI read from a Bash command the Agent ran. */
export interface CliCall {
  /** The first word after the global flags, such as `remove`; null when there is none. */
  readonly command: string | null;
  readonly positionals: readonly string[];
  /** Each flag's last value by its name without dashes; a bare switch reads `true`. */
  readonly flags: ReadonlyMap<string, string>;
  /** Whether its Bash call succeeded: false when the tool result is an error, null when no result came. */
  readonly ran: boolean | null;
}

const OPERATORS = ["&&", "||", ";", "|", "&", "\n"] as const;
const KERNEL_SWITCHES: readonly string[] = ["help", "schema", "json", "version", "dry-run"];
const SWITCH_VALUES: readonly string[] = ["true", "false"];
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const TRUE = "true";

interface Scanner {
  readonly pieces: string[][];
  words: string[];
  word: string | null;
}

const endWord = (s: Scanner): void => {
  if (s.word !== null) s.words.push(s.word);
  s.word = null;
};

const endPiece = (s: Scanner): void => {
  endWord(s);
  if (s.words.length > 0) s.pieces.push(s.words);
  s.words = [];
};

/** `&` in `2>&1` or `&>file` redirects output rather than ending a command. */
const isRedirection = (s: Scanner, line: string, at: number, operator: string): boolean =>
  operator === "&" && (/[<>]$/.test(s.word ?? "") || line[at + 1] === ">");

/** Reads one quoted run starting at `start`, the opening quote; returns its text and the index after the closing quote, or null when left open. */
function quoted(line: string, start: number): [string, number] | null {
  const quote = line[start];
  let text = "";
  for (let i = start + 1; i < line.length; i++) {
    const c = line[i];
    if (c === quote) return [text, i + 1];
    if (quote === '"' && c === "\\" && i + 1 < line.length) {
      i++;
      text += line[i];
    } else text += c;
  }
  return null;
}

/** Reads one piece of a word at `at`: a quoted run, an escaped character, or one plain character; null for a quote left open. */
function wordPart(line: string, at: number): [string, number] | null {
  const c = line[at] ?? "";
  if (c === "'" || c === '"') return quoted(line, at);
  if (c !== "\\" || at + 1 >= line.length) return [c, at + 1];
  const escaped = line[at + 1] ?? "";
  return [escaped === "\n" ? "" : escaped, at + 2];
}

/** Reads what starts at `at` into the scanner and returns where the next step starts; null for a quote left open. */
function step(s: Scanner, line: string, at: number): number | null {
  const c = line[at];
  const operator = OPERATORS.find((op) => line.startsWith(op, at));
  if (operator !== undefined && !isRedirection(s, line, at, operator)) {
    endPiece(s);
    return at + operator.length;
  }
  if (c === " " || c === "\t") {
    endWord(s);
    return at + 1;
  }
  if (c === "#" && s.word === null) {
    const newline = line.indexOf("\n", at);
    return newline === -1 ? line.length : newline;
  }
  const part = wordPart(line, at);
  if (part === null) return null;
  s.word = (s.word ?? "") + part[0];
  return part[1];
}

/**
 * Splits a shell command into simple commands at `&&`, `||`, `;`, `|`, `&` and newlines, each as its words, honouring
 * single and double quotes, backslashes and `#` comments; null when a quote is left open. Expansions stay literal.
 */
function simpleCommands(line: string): string[][] | null {
  const s: Scanner = { pieces: [], words: [], word: null };
  for (let at: number | null = 0; at < line.length;) {
    at = step(s, line, at);
    if (at === null) return null;
  }
  endPiece(s);
  return s.pieces;
}

/** The CLI whose calls are read: its command and its own switches, the flags that take no value. */
export interface CliShape {
  readonly executable: string;
  readonly switches: readonly string[];
}

const isCli = (cli: CliShape, word: string): boolean =>
  word === cli.executable || word.endsWith(`/${cli.executable}`);

interface Flag {
  readonly name: string;
  readonly value: string | null;
  readonly tookNext: boolean;
}

/** Reads `--name`, `--name=value` or `--name value`; a switch takes the next word only when it is `true` or `false`. */
function flagOf(cli: CliShape, word: string, following: string | undefined): Flag {
  const eq = word.indexOf("=");
  const name = word.slice(2, eq === -1 ? undefined : eq);
  if (eq !== -1) return { name, value: word.slice(eq + 1), tookNext: false };
  if (KERNEL_SWITCHES.includes(name) || cli.switches.includes(name)) {
    const valued = following !== undefined && SWITCH_VALUES.includes(following);
    return { name, value: valued ? following : TRUE, tookNext: valued };
  }
  return { name, value: following ?? null, tookNext: following !== undefined };
}

interface Words {
  readonly named: readonly string[];
  readonly flags: ReadonlyMap<string, string>;
}

/** Sorts the words after the executable into flags and the rest, the command first. */
function sorted(cli: CliShape, words: readonly string[]): Words {
  const named: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? "";
    if (word === "-h") flags.set("help", TRUE);
    else if (!word.startsWith("--")) named.push(word);
    else {
      const flag = flagOf(cli, word, words[i + 1]);
      if (flag.value !== null) flags.set(flag.name, flag.value);
      if (flag.tookNext) i++;
    }
  }
  return { named, flags };
}

/** Reads a simple command's words as a call of `cli` the way the kernel does: global flags may come before the command. */
function cliCall(cli: CliShape, words: readonly string[], ran: boolean | null): CliCall | null {
  const start = words.findIndex((word) => !ASSIGNMENT.test(word));
  const executable = words[start];
  if (executable === undefined || !isCli(cli, executable)) return null;
  const rest = words.slice(start + 1);
  const end = rest.indexOf("--");
  const { named, flags } = sorted(cli, end === -1 ? rest : rest.slice(0, end));
  const [command = null, ...positionals] = named;
  return {
    command,
    positionals: [...positionals, ...(end === -1 ? [] : rest.slice(end + 1))],
    flags,
    ran,
  };
}

/** The calls of `cli` in the Bash commands a run made, in order. */
export const cliCallsOf = (cli: CliShape, calls: readonly ShellCall[]): CliCall[] =>
  calls.flatMap((call) => cliCalls(cli, call.command, call.ran));

/** The calls of `cli` in one Bash command, in order, each marked with whether that Bash call succeeded. */
export function cliCalls(cli: CliShape, line: string, ran: boolean | null): CliCall[] {
  return (simpleCommands(line) ?? []).flatMap((words) => cliCall(cli, words, ran) ?? []);
}

const PRINT_ONLY: readonly string[] = ["help", "schema", "version"];

/** Whether the call runs its command, rather than printing help, a schema or the version and exiting 0. */
export const runsCommand = (call: CliCall): boolean =>
  PRINT_ONLY.every((name) => call.flags.get(name) !== TRUE);

export const isDryRun = (call: CliCall): boolean =>
  call.flags.get("dry-run") === TRUE && runsCommand(call);

/** The id a call names, by `--id` or its first positional; null when it names none that is a number. */
export function idOf(call: CliCall): number | null {
  const raw = call.flags.get("id") ?? call.positionals[0];
  if (raw === undefined || raw.trim() === "") return null;
  const id = Number(raw);
  return Number.isInteger(id) ? id : null;
}
