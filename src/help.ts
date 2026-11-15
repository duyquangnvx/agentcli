import { effectOf, flatten, isCommand, type AnyCommand, type CommandTree } from "./command.js";
import { ExitCode } from "./errors.js";
import { fieldsOf, GLOBAL_FLAGS, toJsonSchema, type FieldSpec } from "./parse.js";
import { kebab, shellQuote } from "./util.js";

export interface CliMeta {
  name: string;
  version: string;
  description?: string;
  /** Environment variables the CLI reads, by name, with what each one does. */
  env?: Record<string, string>;
}

const OUTPUT_CONTRACT =
  'Output: piped or with --json, stdout is one JSON line: {"ok":true,"data":…} or ' +
  '{"ok":false,"error":{"code","message","hint","retryable"}}. A partial result adds "next" with the ' +
  'command that fetches the rest; a --dry-run result adds "dryRun":true. Logs go to stderr. ' +
  `Exit codes: ${Object.entries(ExitCode)
    .map(([name, code]) => `${code} ${kebab(name).replace(/-/g, " ")}`)
    .join(", ")}.`;

function table(rows: [string, string][]): string {
  const width = Math.max(...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`.trimEnd()).join("\n");
}

function typeLabel(field: FieldSpec): string {
  const scalar = field.enum ? field.enum.join("|") : field.kind === "array" ? field.itemKind : field.kind;
  if (field.kind === "boolean") return "";
  return field.kind === "array" ? ` <${scalar}>...` : ` <${scalar}>`;
}

function usageLine(name: string, path: string[], command: AnyCommand): string {
  const fields = new Map(fieldsOf(command).map((f) => [f.key, f]));
  const positionals = (command.positionals ?? []).map((key: string) => {
    const field = fields.get(key);
    const label = field?.kind === "array" ? `${key}...` : key;
    return field?.required ? `<${label}>` : `[${label}]`;
  });
  return [name, ...path, ...positionals, "[flags]"].join(" ");
}

const isDefault = (field: FieldSpec, value: unknown): boolean =>
  field.default !== undefined && JSON.stringify(field.default) === JSON.stringify(value);

/** Render an input object as the shortest command line that produces it; flags equal to their default are left out. */
export function exampleLine(name: string, path: string[], command: AnyCommand, input: Record<string, unknown>): string {
  const positionals: string[] = command.positionals ?? [];
  const parts = [name, ...path];
  const text = (value: unknown) => shellQuote(typeof value === "string" ? value : JSON.stringify(value));
  for (const key of positionals) {
    const value = input[key];
    if (value === undefined) break;
    parts.push(...(Array.isArray(value) ? value.map(text) : [text(value)]));
  }
  for (const field of fieldsOf(command)) {
    const value = input[field.key];
    if (value === undefined || positionals.includes(field.key) || isDefault(field, value)) continue;
    if (typeof value === "boolean") parts.push(value ? field.flag : `--no-${field.flag.slice(2)}`);
    else if (Array.isArray(value)) for (const item of value) parts.push(field.flag, text(item));
    else parts.push(field.flag, text(value));
  }
  if (effectOf(command) === "destructive") parts.push("--yes");
  return parts.join(" ");
}

export function commandHelp(meta: CliMeta, path: string[], command: AnyCommand): string {
  const positionals: string[] = command.positionals ?? [];
  const effect = effectOf(command);
  const flags = fieldsOf(command).map((field): [string, string] => {
    const notes = [
      field.required ? "required" : field.default !== undefined ? `default: ${JSON.stringify(field.default)}` : "optional",
      positionals.includes(field.key) ? `positional ${positionals.indexOf(field.key) + 1}` : "",
    ].filter(Boolean);
    return [`${field.flag}${typeLabel(field)}`, `${field.description ?? ""} (${notes.join(", ")})`.trim()];
  });
  const examples = (command.examples ?? []).map(
    (ex: { description?: string; input: Record<string, unknown> }) =>
      `${ex.description ? `  # ${ex.description}\n` : ""}  ${exampleLine(meta.name, path, command, ex.input)}`,
  );
  return [
    `Usage: ${usageLine(meta.name, path, command)}`,
    command.description + (effect === "destructive" ? "\nDestructive: requires --yes." : ""),
    flags.length ? `Flags:\n${table(flags)}` : "",
    examples.length ? `Examples:\n${examples.join("\n")}` : "",
    `Also: --input <json|@file|-> passes all flags as one JSON object. --schema prints input/output JSON Schema.` +
      (effect === "read" ? "" : " --dry-run shows what would change without changing it."),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function groupHelp(meta: CliMeta, path: string[], tree: CommandTree): string {
  const commands = flatten(tree, path).map(({ path: p, command }): [string, string] => [
    p.join(" "),
    command.description + (effectOf(command) === "destructive" ? " (destructive)" : ""),
  ]);
  const globals = Object.entries(GLOBAL_FLAGS).map(([name, flag]): [string, string] => [
    `--${kebab(name)}${flag.takesValue ? " <value>" : ""}`,
    flag.description,
  ]);
  return [
    path.length ? "" : `${meta.name} ${meta.version}${meta.description ? ` — ${meta.description}` : ""}`,
    `Usage: ${[meta.name, ...path].join(" ")} <command> [flags]`,
    `Commands:\n${table(commands)}`,
    `Global flags:\n${table(globals)}`,
    !path.length && meta.env ? `Environment:\n${table(Object.entries(meta.env))}` : "",
    `Run "${meta.name} <command> --help" for a command's flags and examples.`,
    OUTPUT_CONTRACT,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function describeCommand(meta: CliMeta, path: string[], command: AnyCommand) {
  return {
    command: path.join(" "),
    description: command.description,
    usage: usageLine(meta.name, path, command),
    effect: effectOf(command),
    ...(command.positionals?.length && { positionals: command.positionals }),
    input: toJsonSchema(command.input, "input"),
    ...(command.output && { output: toJsonSchema(command.output, "output") }),
    ...(command.examples?.length && {
      examples: command.examples.map((ex: { input: Record<string, unknown> }) =>
        exampleLine(meta.name, path, command, ex.input),
      ),
    }),
  };
}

/** Machine-readable description of a command or a whole subtree. */
export function describe(meta: CliMeta, path: string[], node: AnyCommand | CommandTree) {
  if (isCommand(node)) return describeCommand(meta, path, node);
  return {
    name: meta.name,
    version: meta.version,
    ...(meta.description && { description: meta.description }),
    ...(meta.env && { env: meta.env }),
    globalFlags: Object.fromEntries(Object.entries(GLOBAL_FLAGS).map(([k, v]) => [`--${kebab(k)}`, v.description])),
    commands: flatten(node, path).map((entry) => describeCommand(meta, entry.path, entry.command)),
  };
}
