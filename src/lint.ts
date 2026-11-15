import { flatten, type CommandTree } from "./command.js";
import { commandLineOf, GLOBAL_FLAGS } from "./command-line.js";

export interface LintIssue {
  command: string;
  rule: "description" | "field-description" | "reserved-flag" | "positional" | "examples" | "example-invalid";
  message: string;
}

/**
 * Checks that every command is self-explanatory to an agent that has only `--help` to go on.
 * Assert `cli.lint()` is empty in a test so a coding agent gets the feedback while authoring.
 */
export function lint(tree: CommandTree): LintIssue[] {
  const issues: LintIssue[] = [];
  for (const { path, command } of flatten(tree)) {
    const name = path.join(" ");
    const add = (rule: LintIssue["rule"], message: string) => issues.push({ command: name, rule, message });
    const { fields, positionals } = commandLineOf(command);
    const keys = new Set(fields.map((f) => f.key));

    if (!command.description?.trim()) add("description", "Command has no description.");

    for (const field of fields) {
      if (!field.description?.trim()) {
        add("field-description", `Input field "${field.key}" has no .describe().`);
      }
      if (Object.hasOwn(GLOBAL_FLAGS, field.key)) {
        add("reserved-flag", `Input field "${field.key}" collides with the global ${field.flag} flag.`);
      }
      const negated = fields.find((other) => other.kind === "boolean" && `--no-${other.flag.slice(2)}` === field.flag);
      if (negated) {
        add("reserved-flag", `Input field "${field.key}" is spelled ${field.flag}, which negates "${negated.key}".`);
      }
    }

    for (const [index, key] of positionals.entries()) {
      const field = fields.find((f) => f.key === key);
      if (!keys.has(key)) add("positional", `Positional "${key}" is not an input field.`);
      else if (field?.kind === "array" && index !== positionals.length - 1) {
        add("positional", `Array positional "${key}" must be last.`);
      }
    }

    if (!command.examples?.length) add("examples", "Command has no examples.");
    for (const [index, example] of (command.examples ?? []).entries()) {
      const result = command.input.safeParse(example.input);
      if (!result.success) {
        const first = result.error.issues[0];
        add("example-invalid", `Example ${index + 1} fails the input schema: ${first?.path.join(".")}: ${first?.message}`);
      }
    }
  }
  return issues;
}
