import type { FrameworkCode } from "./errors.ts";

/** Flags the framework owns. Input schemas may not use these keys. */
export const GLOBAL_FLAGS = {
  help: { takesValue: false, description: "Show help for the CLI or a command" },
  schema: { takesValue: false, description: "Print commands with input/output JSON Schema" },
  json: {
    takesValue: false,
    description: "Print JSON: data on stdout, errors on stderr (default when stdout is not a TTY)",
  },
  input: {
    takesValue: true,
    description: "Whole input as JSON from @file or - (stdin). Flags override it",
  },
  fields: {
    takesValue: true,
    description:
      "Comma-separated dot-paths to keep in the result, checked against the output schema (not checked in a dry run)",
  },
  dryRun: {
    takesValue: false,
    description: "Print what would change and the call that makes it, without changing anything",
  },
  version: { takesValue: false, description: "Print the version and the docs folder" },
} as const;

export type GlobalName = keyof typeof GLOBAL_FLAGS;

/** A global flag that takes a value, such as `--input @file.json`. */
export type OptionName = {
  [K in GlobalName]: (typeof GLOBAL_FLAGS)[K]["takesValue"] extends true ? K : never;
}[GlobalName];

export type SwitchName = Exclude<GlobalName, OptionName>;

/** A global flag a command does not take, failing with its own error instead of UNKNOWN_FLAG. */
export interface GlobalRefusal {
  readonly kind: "global";
  readonly flag: SwitchName;
  readonly code: FrameworkCode;
  /** Follows the command's label: `"todo list" <reason>.` */
  readonly reason: string;
  readonly hint: string;
}

/** Flags a command does not know, typed while its switch field `under` is on, whose UNKNOWN_FLAG carries `hint` instead of the usual guess. */
export interface SwitchedRefusal {
  readonly kind: "switched";
  readonly flags: readonly string[];
  readonly under: string;
  readonly hint: (typed: string) => string;
}

export type Refusal = GlobalRefusal | SwitchedRefusal;
