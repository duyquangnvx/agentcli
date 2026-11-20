import { describe, expect, test } from "vitest";
import { type Task, type Todo, taskById } from "../src/tasks.ts";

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
