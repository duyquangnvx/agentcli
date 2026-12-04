import { expect, test } from "vitest";
import { z } from "zod";

import { cli as todo } from "../../../examples/todo/src/cli.ts";
import { add } from "../../../examples/todo/src/commands/add.ts";
import { done } from "../../../examples/todo/src/commands/done.ts";
import { list } from "../../../examples/todo/src/commands/list.ts";
import { remove } from "../../../examples/todo/src/commands/remove.ts";
import { report } from "../../../examples/todo/src/commands/report.ts";
import { show } from "../../../examples/todo/src/commands/show.ts";
import { todoCalls } from "../src/calls.ts";

interface Authored {
  readonly positionals?: readonly string[];
  readonly examples?: readonly { readonly input: Readonly<Record<string, unknown>> }[];
}

const authored: Readonly<Record<string, Authored>> = { add, list, show, done, remove, report };

const Schema = z.object({
  commands: z.array(
    z.object({
      command: z.string(),
      examples: z.array(z.object({ line: z.string() })).default([]),
    }),
  ),
});

const flagValue = (value: unknown): string => String(Array.isArray(value) ? value.at(-1) : value);

const expectedCall = (
  command: string,
  positionals: readonly string[],
  input: Readonly<Record<string, unknown>>,
) => ({
  command,
  positionals: positionals.map((key) => String(input[key])),
  flags: new Map(
    Object.entries(input)
      .filter(([key]) => !positionals.includes(key))
      .map(([key, value]): [string, string] => [key, flagValue(value)]),
  ),
  ran: true,
});

test("reads every example line the todo CLI renders as its example's input", async () => {
  const schema = Schema.parse((await todo.run(["--schema"])).data);
  const rendered = schema.commands.filter((command) => command.examples.length > 0);
  expect(rendered.map((command) => command.command).toSorted()).toEqual(
    Object.keys(authored).toSorted(),
  );
  for (const { command, examples } of rendered) {
    const definition = authored[command];
    const inputs = definition?.examples ?? [];
    expect(examples).toHaveLength(inputs.length);
    examples.forEach(({ line }, index) => {
      const input = inputs[index]?.input ?? {};
      expect(todoCalls(line, true), line).toEqual([
        expectedCall(command, definition?.positionals ?? [], input),
      ]);
    });
  }
});
