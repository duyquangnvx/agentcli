import { hasHelpAlias } from "./command-line.ts";
import type { CommandTree } from "./command.ts";

const HELP_TOPICS = ["output", "errors"] as const;

export type HelpTopic = (typeof HELP_TOPICS)[number];

export const isHelpTopic = (word: string): word is HelpTopic =>
  HELP_TOPICS.some((topic) => topic === word);

/** The Help Topic `argv` opens: exactly `help <topic>`, in a tree that leaves `help` to the framework. */
export function helpTopicOf(argv: readonly string[], tree: CommandTree): HelpTopic | undefined {
  const [first, topic, ...rest] = argv;
  if (first !== "help" || topic === undefined || rest.length || !hasHelpAlias(tree))
    return undefined;
  return isHelpTopic(topic) ? topic : undefined;
}
