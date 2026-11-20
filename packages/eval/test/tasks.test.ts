import { describe, expect, test } from "vitest";
import { loadFixture, type Task, type Todo, taskById } from "../src/tasks.ts";

const start: readonly Todo[] = [
  { id: 1, title: "Buy milk", priority: "medium", tags: ["home"], done: false },
  { id: 7, title: "File taxes", priority: "high", tags: ["money", "q4"], done: false },
  { id: 9, title: "File taxes receipts", priority: "low", tags: ["money"], done: false },
];

const task = (id: number): Task => {
  const found = taskById(id);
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

  test("fails when the store is not a list of todos", () => {
    expect(score(undefined)).toEqual({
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
