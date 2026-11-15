import { type CommandTree, flatten } from "./command.js";
import { commandLineOf, GLOBAL_FLAGS } from "./command-line.js";

/** Fails unless every command is callable and self-explanatory to an agent that has only `--help` to go on. */
export function validateCommands(tree: CommandTree): void {
  const issues: string[] = [];
  for (const { path, command } of flatten(tree)) {
    const add = (message: string) =>
      issues.push(`  ${path.join(" ")}: ${message}`);
    const { fields, positionals } = commandLineOf(command);
    const byKey = new Map(fields.map((f) => [f.key, f]));

    if (!command.description?.trim()) add("Command has no description.");

    for (const field of fields) {
      if (!field.description?.trim())
        add(`Input field "${field.key}" has no .describe().`);
      if (Object.hasOwn(GLOBAL_FLAGS, field.key)) {
        add(
          `Input field "${field.key}" collides with the global ${field.flag} flag.`,
        );
      }
      const negated = fields.find(
        (other) =>
          other.kind === "boolean" &&
          `--no-${other.flag.slice(2)}` === field.flag,
      );
      if (negated)
        add(
          `Input field "${field.key}" is spelled ${field.flag}, which negates "${negated.key}".`,
        );
    }

    for (const [index, key] of positionals.entries()) {
      const field = byKey.get(key);
      if (positionals.indexOf(key) !== index) {
        add(`Positional "${key}" is listed more than once.`);
        continue;
      }
      if (!field) add(`Positional "${key}" is not an input field.`);
      else if (field.kind === "array" && index !== positionals.length - 1) {
        add(`Array positional "${key}" must be last.`);
      }
      const optional = positionals
        .slice(0, index)
        .find((earlier) => byKey.get(earlier)?.required === false);
      if (field?.required && optional) {
        add(
          `Optional positional "${optional}" comes before required "${key}", so "${key}" cannot be passed positionally alone.`,
        );
      }
    }

    for (const [index, example] of command.examples.entries()) {
      const result = command.input.safeParse(example.input);
      if (!result.success) {
        const first = result.error.issues[0];
        add(
          `Example ${index + 1} fails the input schema: ${first?.path.join(".")}: ${first?.message}`,
        );
      }
    }
  }
  if (issues.length)
    throw new Error(["Invalid command definitions:", ...issues].join("\n"));
}
