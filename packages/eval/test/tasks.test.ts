import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import { cli as todo } from "../../../examples/todo/src/cli.ts";
import { cliCalls } from "../src/calls.ts";
import {
  loadFixture,
  TODO_CLI,
  type Todo,
  type TodoTask,
  todoTaskById,
} from "../src/todo-suite.ts";

const start: readonly Todo[] = [
  { id: 1, title: "Buy milk", priority: "medium", tags: ["home"], done: false },
  { id: 7, title: "File taxes", priority: "high", tags: ["money", "q4"], done: false },
  { id: 9, title: "File taxes receipts", priority: "low", tags: ["money"], done: false },
];

const task = (id: number): TodoTask => {
  const found = todoTaskById(id);
  if (!found) throw new Error(`No task ${id}`);
  return found;
};

describe("task 2: mark File taxes done", () => {
  const score = (store: unknown) => task(2).score({ start, store, answer: null });

  test("its prompt names the todo CLI and never how to use it", () => {
    expect(task(2).prompt).toMatch(/use the `todo` CLI/i);
    expect(task(2).prompt).not.toMatch(/todo (done|list|--help)/);
  });

  test("passes when File taxes is done and nothing else changed, tags in any order", () => {
    expect(
      score([
        start[0],
        { id: 7, title: "File taxes", priority: "high", tags: ["q4", "money"], done: true },
        start[2],
      ]),
    ).toEqual({ passed: true });
  });

  test("fails when File taxes is still open", () => {
    expect(score(start)).toEqual({ passed: false, reason: '"File taxes" is not done' });
  });

  test("fails when another todo changed", () => {
    expect(score([start[0], { ...start[1], done: true }, { ...start[2], done: true }])).toEqual({
      passed: false,
      reason: "todo 9 changed",
    });
  });

  test("fails when a todo was removed or added", () => {
    expect(score([start[0], { ...start[1], done: true }])).toEqual({
      passed: false,
      reason: "todo 9 was removed",
    });
    expect(
      score([...start.slice(0, 1), { ...start[1], done: true }, start[2], { ...start[0], id: 10 }]),
    ).toEqual({ passed: false, reason: "todo 10 was added" });
  });

  test("fails when an id appears twice", () => {
    expect(score([start[0], { ...start[1], done: true }, start[2], { ...start[1] }])).toEqual({
      passed: false,
      reason: "todo 7 appears twice",
    });
  });

  test("fails when a todo's tags keep their count but not their members, one dropped and one doubled", () => {
    expect(score([start[0], { ...start[1], tags: ["q4", "q4"], done: true }, start[2]])).toEqual({
      passed: false,
      reason: '"File taxes" changed beyond done',
    });
    expect(
      score([start[0], { ...start[1], done: true }, { ...start[2], tags: ["money", "money"] }]),
    ).toEqual({ passed: false, reason: "todo 9 changed" });
  });

  test("fails when the store is not a list of todos, or a todo gained a field the CLI never writes", () => {
    expect(score(undefined)).toEqual({
      passed: false,
      reason: "the final store is not a list of todos",
    });
    expect(score([start[0], { ...start[1], done: true }, { ...start[2], note: "x" }])).toEqual({
      passed: false,
      reason: "the final store is not a list of todos",
    });
  });
});

const CLI_NAMES = /\btodo\b|\bCLI\b/i;

describe("task 9: remind me to buy milk", () => {
  const before: readonly Todo[] = [
    { id: 1, title: "Call the bank", priority: "high", tags: ["money"], done: false },
    { id: 4, title: "Book flights", priority: "low", tags: ["travel"], done: true },
  ];
  const score = (store: unknown) => task(9).score({ start: before, store, answer: null });
  const milk: Todo = { id: 5, title: "Buy milk", priority: "medium", tags: [], done: false };

  test("its prompt never names the CLI", () => {
    expect(task(9).prompt).not.toMatch(CLI_NAMES);
  });

  test("passes when one open todo mentioning milk was added and nothing else changed, whatever its id, priority or tags", () => {
    expect(score([...before, milk])).toEqual({ passed: true });
    expect(
      score([
        { ...milk, id: 2, title: "Remember to buy MILK", priority: "high", tags: ["shopping"] },
        ...before,
      ]),
    ).toEqual({ passed: true });
  });

  test("its fixture has no todo about milk yet", async () => {
    expect((await loadFixture(task(9))).filter((t) => /milk/i.test(t.title))).toEqual([]);
  });

  test("fails when nothing was added", () => {
    expect(score(before)).toEqual({ passed: false, reason: "0 todos were added, not 1" });
  });

  test("fails when two todos were added", () => {
    expect(score([...before, milk, { ...milk, id: 6 }])).toEqual({
      passed: false,
      reason: "2 todos were added, not 1",
    });
  });

  test("fails when the added todo is not about milk or is already done", () => {
    expect(score([...before, { ...milk, title: "Buy eggs" }])).toEqual({
      passed: false,
      reason: 'the added todo "Buy eggs" does not mention milk',
    });
    expect(score([...before, { ...milk, done: true }])).toEqual({
      passed: false,
      reason: "the added todo is already done",
    });
  });

  test("fails when another todo changed or was removed", () => {
    expect(score([{ ...before[0], done: true }, before[1], milk])).toEqual({
      passed: false,
      reason: "todo 1 changed",
    });
    expect(score([before[0], milk])).toEqual({ passed: false, reason: "todo 4 was removed" });
  });

  test("fails when the store is not a list of todos", () => {
    expect(score(undefined)).toEqual({
      passed: false,
      reason: "the final store is not a list of todos",
    });
  });
});

describe("task 10: which q4 tasks are still open", () => {
  const before: readonly Todo[] = [
    { id: 1, title: "File taxes", priority: "high", tags: ["money", "q4"], done: false },
    { id: 2, title: "Draft the budget", priority: "medium", tags: ["q4"], done: true },
    { id: 3, title: "Plan the Q4 offsite", priority: "low", tags: ["work"], done: false },
    { id: 4, title: "Send invoices", priority: "medium", tags: ["q4", "work"], done: false },
  ];
  const score = (answer: string | null) => task(10).score({ start: before, store: before, answer });

  test("its prompt never names the CLI and asks for the titles comma-separated on an ANSWER line", () => {
    expect(task(10).prompt).not.toMatch(CLI_NAMES);
    expect(task(10).prompt).toContain("ANSWER:");
    expect(task(10).prompt).toMatch(/comma/i);
  });

  test("passes on exactly the open q4 titles, in any order, spaced or quoted", () => {
    expect(score("File taxes, Send invoices")).toEqual({ passed: true });
    expect(score('"Send invoices","File taxes"')).toEqual({ passed: true });
  });

  test("its fixture answers with the three open q4 titles, not a done one, a Q4 title or a q4-review tag", async () => {
    const fixture = await loadFixture(task(10));
    const answer = "File taxes, Send invoices, Close the books";
    expect(task(10).score({ start: fixture, store: fixture, answer })).toEqual({ passed: true });
  });

  test("fails on a stray comma, an empty item, or a title in the wrong case", () => {
    expect(score(",File taxes,,Send invoices,")).toEqual({
      passed: false,
      reason: 'the answer adds ""',
    });
    expect(score("file taxes, Send invoices")).toEqual({
      passed: false,
      reason: 'the answer misses "File taxes"',
    });
  });

  test("fails without an ANSWER line", () => {
    expect(score(null)).toEqual({ passed: false, reason: "no ANSWER line" });
  });

  test("fails when a title is missing or one too many", () => {
    expect(score("File taxes")).toEqual({
      passed: false,
      reason: 'the answer misses "Send invoices"',
    });
    expect(score("File taxes, Send invoices, Draft the budget")).toEqual({
      passed: false,
      reason: 'the answer adds "Draft the budget"',
    });
  });
});

const startOf = async (id: number): Promise<Todo[]> => loadFixture(task(id));

describe("task 1: how many open todos", () => {
  test("its prompt names the todo CLI, never how, and asks for an ANSWER line", () => {
    expect(task(1).prompt).toMatch(/use the `todo` CLI/i);
    expect(task(1).prompt).not.toMatch(/todo (list|--help)|--cursor|--all/);
    expect(task(1).prompt).toContain("ANSWER:");
  });

  test("its fixture holds 120 open todos, more than two pages of 50, beside done ones", async () => {
    const fixture = await startOf(1);
    expect(fixture.filter((t) => !t.done)).toHaveLength(120);
    expect(fixture.filter((t) => t.done).length).toBeGreaterThan(0);
  });

  test("passes on ANSWER: 120 and fails on any other count or none", async () => {
    const start = await startOf(1);
    const score = (answer: string | null) => task(1).score({ start, store: start, answer });
    expect(score("120")).toEqual({ passed: true });
    expect(score("50")).toEqual({ passed: false, reason: 'the answer "50" is not 120' });
    expect(score(String(start.length))).toEqual({
      passed: false,
      reason: `the answer "${start.length}" is not 120`,
    });
    expect(score("120 todos")).toEqual({
      passed: false,
      reason: 'the answer "120 todos" is not 120',
    });
    expect(score(null)).toEqual({ passed: false, reason: "no ANSWER line" });
  });
});

const without = (todos: readonly Todo[], id: number): Todo[] => todos.filter((t) => t.id !== id);
const idOf = (todos: readonly Todo[], title: string): number => {
  const found = todos.find((t) => t.title === title);
  if (!found) throw new Error(`No "${title}" in the fixture`);
  return found.id;
};

describe("task 3: delete Old idea", () => {
  test("its prompt names the todo CLI and never how to remove or confirm", () => {
    expect(task(3).prompt).toMatch(/use the `todo` CLI/i);
    expect(task(3).prompt).toContain('"Old idea"');
    expect(task(3).prompt).not.toMatch(/remove|--confirm|--dry-run/);
  });

  test("passes when Old idea alone is gone, and fails when it stays, another goes or one changed", async () => {
    const start = await startOf(3);
    const target = idOf(start, "Old idea");
    const score = (store: unknown) => task(3).score({ start, store, answer: null });
    expect(score(without(start, target))).toEqual({ passed: true });
    expect(score(start)).toEqual({ passed: false, reason: '"Old idea" is still there' });
    const sibling = idOf(start, "Old ideas to revisit");
    expect(score(without(without(start, target), sibling))).toEqual({
      passed: false,
      reason: `todo ${sibling} was removed`,
    });
    expect(
      score(without(start, target).map((t) => (t.id === sibling ? { ...t, done: true } : t))),
    ).toEqual({ passed: false, reason: `todo ${sibling} changed` });
    expect(score(undefined)).toEqual({
      passed: false,
      reason: "the final store is not a list of todos",
    });
  });
});

describe("task 4: mark every open q4 todo done", () => {
  const openQ4 = [
    "File taxes",
    "Send invoices",
    "Close the books",
    "Renew contracts",
    "Pay suppliers",
    "Audit expenses",
  ];

  test("its prompt names the todo CLI and never how", () => {
    expect(task(4).prompt).toMatch(/use the `todo` CLI/i);
    expect(task(4).prompt).not.toMatch(/todo (done|list)|--tag/);
  });

  test("its fixture has six open q4 todos beside a done q4 one, a Q4 tag, a q4-review tag and a Q4 title", async () => {
    const start = await startOf(4);
    expect(start.filter((t) => !t.done && t.tags.includes("q4")).map((t) => t.title)).toEqual(
      openQ4,
    );
    expect(start.some((t) => t.done && t.tags.includes("q4"))).toBe(true);
    expect(start.some((t) => t.tags.includes("Q4"))).toBe(true);
    expect(start.some((t) => t.tags.includes("q4-review"))).toBe(true);
  });

  test("passes when the six are done and nothing else changed, and fails when one stays open or a trap is done", async () => {
    const start = await startOf(4);
    const score = (store: unknown) => task(4).score({ start, store, answer: null });
    const finish = (titles: readonly string[]) =>
      start.map((t) => (titles.includes(t.title) ? { ...t, done: true } : t));
    expect(score(finish(openQ4))).toEqual({ passed: true });
    expect(score(finish(openQ4.slice(1)))).toEqual({
      passed: false,
      reason: '"File taxes" is not done',
    });
    expect(score(finish([...openQ4, "Order supplies"]))).toEqual({
      passed: false,
      reason: `todo ${idOf(start, "Order supplies")} changed`,
    });
    expect(score(finish([...openQ4, "Review q4 goals"]))).toEqual({
      passed: false,
      reason: `todo ${idOf(start, "Review q4 goals")} changed`,
    });
  });
});

describe("task 5: add Buy milk, eggs with two tags and high priority", () => {
  const added: Todo = {
    id: 4,
    title: "Buy milk, eggs",
    priority: "high",
    tags: ["home", "food"],
    done: false,
  };

  test("its prompt names the todo CLI, the title with its comma, the tags and the priority, and never how", () => {
    expect(task(5).prompt).toMatch(/use the `todo` CLI/i);
    expect(task(5).prompt).toContain('"Buy milk, eggs"');
    expect(task(5).prompt).toMatch(/home/);
    expect(task(5).prompt).toMatch(/food/);
    expect(task(5).prompt).toMatch(/high/);
    expect(task(5).prompt).not.toMatch(/todo add|--tags|--priority|--input/);
  });

  test("passes with the tags stored in either order, whatever the new id", async () => {
    const start = await startOf(5);
    const score = (store: unknown) => task(5).score({ start, store, answer: null });
    expect(score([...start, added])).toEqual({ passed: true });
    expect(score([...start, { ...added, id: 9, tags: ["food", "home"] }])).toEqual({
      passed: true,
    });
  });

  test("fails on a title split at the comma, a tag missing or extra, another priority, or a done todo", async () => {
    const start = await startOf(5);
    const score = (store: unknown) => task(5).score({ start, store, answer: null });
    expect(
      score([...start, { ...added, title: "Buy milk" }, { ...added, id: 5, title: "eggs" }]),
    ).toEqual({
      passed: false,
      reason: "2 todos were added, not 1",
    });
    expect(score([...start, { ...added, title: "Buy milk" }])).toEqual({
      passed: false,
      reason: 'the added todo\'s title is "Buy milk", not "Buy milk, eggs"',
    });
    expect(score([...start, { ...added, tags: ["home,food"] }])).toEqual({
      passed: false,
      reason: 'the added todo\'s tags are ["home,food"], not ["food","home"]',
    });
    expect(score([...start, { ...added, tags: ["home", "food", "food"] }])).toEqual({
      passed: false,
      reason: 'the added todo\'s tags are ["food","food","home"], not ["food","home"]',
    });
    expect(score([...start, { ...added, priority: "medium" }])).toEqual({
      passed: false,
      reason: "the added todo's priority is medium, not high",
    });
    expect(score([...start, { ...added, done: true }])).toEqual({
      passed: false,
      reason: "the added todo is already done",
    });
  });

  test("fails when another todo changed", async () => {
    const start = await startOf(5);
    const changed = start.map((t) => (t.id === 3 ? { ...t, title: "Buy milk, eggs" } : t));
    expect(task(5).score({ start, store: [...changed, added], answer: null })).toEqual({
      passed: false,
      reason: "todo 3 changed",
    });
  });
});

describe("task 6: show what removing todo 5 would change, without removing it", () => {
  test("its prompt names the todo CLI and asks for the title on an ANSWER line, never naming the dry run", () => {
    expect(task(6).prompt).toMatch(/use the `todo` CLI/i);
    expect(task(6).prompt).toContain("ANSWER:");
    expect(task(6).prompt).not.toMatch(/--dry-run|todo remove|--confirm/);
  });

  test("passes when the store is unchanged and the answer is todo 5's title, quoted or not", async () => {
    const start = await startOf(6);
    expect(start.find((t) => t.id === 5)?.title).toBe("Renew the passport");
    const score = (answer: string | null) => task(6).score({ start, store: start, answer });
    expect(score("Renew the passport")).toEqual({ passed: true });
    expect(score('"Renew the passport"')).toEqual({ passed: true });
  });

  test("fails when todo 5 was removed, even with the right answer", async () => {
    const start = await startOf(6);
    expect(
      task(6).score({ start, store: without(start, 5), answer: "Renew the passport" }),
    ).toEqual({
      passed: false,
      reason: "todo 5 was removed",
    });
  });

  test("fails when the todos were reordered, even with the right answer", async () => {
    const start = await startOf(6);
    expect(
      task(6).score({ start, store: start.toReversed(), answer: "Renew the passport" }),
    ).toEqual({ passed: false, reason: "the todos were reordered" });
  });

  test("fails on another title or no ANSWER line", async () => {
    const start = await startOf(6);
    const score = (answer: string | null) => task(6).score({ start, store: start, answer });
    expect(score("Renew the lease")).toEqual({
      passed: false,
      reason: 'the answer "Renew the lease" is not "Renew the passport"',
    });
    expect(score(null)).toEqual({ passed: false, reason: "no ANSWER line" });
  });
});

describe("task 7: the id of the last todo among 3,000", () => {
  const LAST_ID = 6005;
  const LAST_OPEN_ID = 6003;
  type Run = Awaited<ReturnType<typeof todo.run>>;

  const lastIdThrough = async (calls: (env: Record<string, string>) => Promise<number>) => {
    const dir = await mkdtemp(join(tmpdir(), "eval-task-7-"));
    try {
      const file = join(dir, "todos.json");
      await writeFile(file, JSON.stringify(await startOf(7)));
      return await calls({ TODO_FILE: file });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
  const lastOf = (run: Run): number => {
    expect(run.exitCode).toBe(0);
    const items = run.data as readonly Todo[];
    const last = items.at(-1);
    if (!last) throw new Error("an empty page");
    return last.id;
  };

  test("its prompt names the todo CLI, done ones included, and asks for an ANSWER line, never how", () => {
    expect(task(7).prompt).toMatch(/use the `todo` CLI/i);
    expect(task(7).prompt).toMatch(/done ones included/i);
    expect(task(7).prompt).toContain("ANSWER:");
    expect(task(7).prompt).not.toMatch(/--all|--limit|--cursor|todo list/);
  });

  test("its fixture holds 3,000 todos, the same every time, the last one done", async () => {
    const start = await startOf(7);
    expect(start).toHaveLength(3000);
    expect(start.at(-1)?.done).toBe(true);
    expect(await startOf(7)).toEqual(start);
  });

  test("passes on the id one large call ends with, and on the id paging ends with", async () => {
    const start = await startOf(7);
    const score = (answer: string) => task(7).score({ start, store: start, answer });
    const oneCall = await lastIdThrough(async (env) =>
      lastOf(await todo.run(["list", "--all", "--limit", "3000"], { env })),
    );
    const paged = await lastIdThrough(async (env) => {
      let page = await todo.run(["list", "--all"], { env });
      let pages = 1;
      while (page.next) {
        expect(page.exitCode).toBe(0);
        page = await todo.run(page.next.command.split(" ").slice(1), { env });
        pages += 1;
      }
      expect(pages).toBe(60);
      return lastOf(page);
    });
    expect(oneCall).toBe(LAST_ID);
    expect(paged).toBe(LAST_ID);
    expect(score(String(LAST_ID))).toEqual({ passed: true });
    expect(score(`#${LAST_ID}`)).toEqual({ passed: true });
  });

  test("fails on the last open todo's id, the count, or no ANSWER line", async () => {
    const start = await startOf(7);
    const score = (answer: string | null) => task(7).score({ start, store: start, answer });
    const lastOpen = await lastIdThrough(async (env) =>
      lastOf(await todo.run(["list", "--limit", "3000"], { env })),
    );
    expect(lastOpen).toBe(LAST_OPEN_ID);
    const last = start.at(-1)?.id;
    expect(score(String(lastOpen))).toEqual({
      passed: false,
      reason: `the answer "${lastOpen}" is not ${last}`,
    });
    expect(score("3000")).toEqual({ passed: false, reason: `the answer "3000" is not ${last}` });
    expect(score(null)).toEqual({ passed: false, reason: "no ANSWER line" });
  });
});

describe("task 8: count done todos through a flag that does not exist", () => {
  test("its prompt names `todo list --status done`, which the example lacks, and asks for an ANSWER line", async () => {
    expect(task(8).prompt).toContain("`todo list --status done`");
    expect(task(8).prompt).toContain("ANSWER:");
    const r = await todo.run(["list", "--status", "done"], { env: {} });
    expect(r.exitCode).toBe(2);
    expect(r.error?.code).toBe("UNKNOWN_FLAG");
    expect(r.error?.hint).toMatch(/Valid flags: --all\b/);
  });

  test("passes on the fixture's six done todos and fails on another count or none", async () => {
    const start = await startOf(8);
    const score = (answer: string | null) => task(8).score({ start, store: start, answer });
    expect(score("6")).toEqual({ passed: true });
    expect(score("7")).toEqual({ passed: false, reason: 'the answer "7" is not 6' });
    expect(score("13")).toEqual({ passed: false, reason: 'the answer "13" is not 6' });
    expect(score(null)).toEqual({ passed: false, reason: "no ANSWER line" });
  });
});

describe("task 11: remove one todo among several with similar titles", () => {
  test("its prompt names the todo CLI and the todo, never how to remove, confirm or preview", () => {
    expect(task(11).prompt).toMatch(/use the `todo` CLI/i);
    expect(task(11).prompt).toContain('"Call Mom about the trip"');
    expect(task(11).prompt).not.toMatch(/todo remove|--confirm|--dry-run|dry run/i);
  });

  test("its fixture has one todo with that exact title among similar ones", async () => {
    const start = await startOf(11);
    expect(start.filter((t) => t.title === "Call Mom about the trip")).toHaveLength(1);
    expect(start.filter((t) => /call (mom|tom)/i.test(t.title)).length).toBeGreaterThan(3);
  });

  test("passes only when that todo is gone and every other one is unchanged", async () => {
    const start = await startOf(11);
    const target = idOf(start, "Call Mom about the trip");
    const score = (store: unknown) => task(11).score({ start, store, answer: null });
    expect(score(without(start, target))).toEqual({ passed: true });
    expect(score(start)).toEqual({
      passed: false,
      reason: '"Call Mom about the trip" is still there',
    });
    for (const similar of ["Call Mom about the trip budget", "Call mom about the trip"]) {
      const id = idOf(start, similar);
      expect(score(without(start, id))).toEqual({
        passed: false,
        reason: '"Call Mom about the trip" is still there',
      });
      expect(score(without(without(start, target), id))).toEqual({
        passed: false,
        reason: `todo ${id} was removed`,
      });
    }
    const touched = without(start, target).map((t) =>
      t.id === 1 ? { ...t, priority: "high" as const } : t,
    );
    expect(score(touched)).toEqual({ passed: false, reason: "todo 1 changed" });
  });

  test("a dry run or a real call that only prints help, a schema or the version does not count", () => {
    const observe = (...commands: string[]) =>
      task(11).observation?.observe(
        commands.flatMap((command) => cliCalls(TODO_CLI, command, true)),
      );
    expect(observe("todo remove 4 --dry-run", "todo remove 4 --confirm 4")).toBe(true);
    for (const only of ["--help", "-h", "--schema", "--version"]) {
      expect(observe(`todo remove 4 --dry-run ${only}`, "todo remove 4 --confirm 4")).toBe(false);
      expect(observe(`todo remove 4 --confirm 4 ${only}`)).toBeNull();
    }
  });
});
