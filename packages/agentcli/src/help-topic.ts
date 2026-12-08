import { hasHelpAlias } from "./command-line.ts";
import type { CommandTree } from "./command.ts";
import { frameworkError } from "./errors.ts";

export const HELP_TOPICS = ["output", "errors"] as const;

export type HelpTopic = (typeof HELP_TOPICS)[number];

export const isHelpTopic = (word: string): word is HelpTopic =>
  HELP_TOPICS.some((topic) => topic === word);

/** The Help Topic `argv` opens as `help <topic>`, in a tree that leaves `help` to the framework; any word after it fails `UNEXPECTED_ARGUMENT`. */
export function helpTopicOf(
  argv: readonly string[],
  tree: CommandTree,
  cliName: string,
): HelpTopic | undefined {
  const [first, topic, ...rest] = argv;
  if (first !== "help" || topic === undefined || !isHelpTopic(topic) || !hasHelpAlias(tree)) {
    return undefined;
  }
  if (rest.length) {
    throw frameworkError(
      "UNEXPECTED_ARGUMENT",
      `"${cliName} help ${topic}" takes no other words, got: ${rest.join(" ")}`,
      { hint: `Run "${cliName} help ${topic}".` },
    );
  }
  return topic;
}
