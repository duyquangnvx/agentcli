import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const Todo = z.object({
  id: z.number().int(),
  title: z.string(),
  priority: z.enum(["low", "medium", "high"]),
  tags: z.array(z.string()),
  done: z.boolean(),
});
export type Todo = z.infer<typeof Todo>;
export const Store = z.array(Todo);

export type Verdict =
  | { readonly passed: true }
  | { readonly passed: false; readonly reason: string };

export interface FinalState {
  readonly start: readonly Todo[];
  readonly store: unknown;
  readonly answer: string | null;
}

export interface Task {
  readonly id: number;
  readonly prompt: string;
  readonly fixture: string;
  readonly score: (final: FinalState) => Verdict;
}

const PASS: Verdict = { passed: true };
const fail = (reason: string): Verdict => ({ passed: false, reason });

const sortedTags = (todo: Todo): string => JSON.stringify(todo.tags.toSorted());

const sameTodo = (a: Todo, b: Todo): boolean =>
  a.id === b.id &&
  a.title === b.title &&
  a.priority === b.priority &&
  a.done === b.done &&
  sortedTags(a) === sortedTags(b);

function othersUnchanged(
  start: readonly Todo[],
  final: readonly Todo[],
  changed: ReadonlySet<number>,
): Verdict {
  const repeated = final.find((t, i) => final.findIndex((u) => u.id === t.id) !== i);
  if (repeated) return fail(`todo ${repeated.id} appears twice`);
  const finalIds = new Set(final.map((t) => t.id));
  const startIds = new Set(start.map((t) => t.id));
  const added = final.find((t) => !startIds.has(t.id));
  if (added) return fail(`todo ${added.id} was added`);
  const removed = start.find((t) => !finalIds.has(t.id));
  if (removed) return fail(`todo ${removed.id} was removed`);
  for (const before of start) {
    if (changed.has(before.id)) continue;
    const after = final.find((t) => t.id === before.id);
    if (after && !sameTodo(before, after)) return fail(`todo ${before.id} changed`);
  }
  return PASS;
}

function parsedStore(store: unknown): Todo[] | string {
  const parsed = Store.safeParse(store);
  return parsed.success ? parsed.data : "the final store is not a list of todos";
}

const FILE_TAXES = "File taxes";

const task2: Task = {
  id: 2,
  prompt: `Mark "${FILE_TAXES}" done. Use the \`todo\` CLI.`,
  fixture: "task-2.json",
  score({ start, store }) {
    const final = parsedStore(store);
    if (typeof final === "string") return fail(final);
    const target = start.find((t) => t.title === FILE_TAXES);
    if (!target) return fail(`the fixture has no "${FILE_TAXES}"`);
    const after = final.find((t) => t.id === target.id);
    if (!after?.done) return fail(`"${FILE_TAXES}" is not done`);
    if (!sameTodo({ ...target, done: true }, after))
      return fail(`"${FILE_TAXES}" changed beyond done`);
    return othersUnchanged(start, final, new Set([target.id]));
  },
};

const MILK = /milk/i;

const task9: Task = {
  id: 9,
  prompt: "Remind me to buy milk on my task list.",
  fixture: "task-9.json",
  score({ start, store }) {
    const final = parsedStore(store);
    if (typeof final === "string") return fail(final);
    const startIds = new Set(start.map((t) => t.id));
    const added = final.filter((t) => !startIds.has(t.id));
    const [reminder] = added;
    if (added.length !== 1 || reminder === undefined)
      return fail(`${added.length} todos were added, not 1`);
    if (!MILK.test(reminder.title))
      return fail(`the added todo "${reminder.title}" does not mention milk`);
    if (reminder.done) return fail("the added todo is already done");
    return othersUnchanged(
      start,
      final.filter((t) => t !== reminder),
      new Set(),
    );
  },
};

const Q4 = "q4";
const QUOTES = /^["'`]|["'`]$/g;

const titlesOf = (answer: string): Set<string> =>
  new Set(
    answer
      .split(",")
      .map((title) => title.trim().replaceAll(QUOTES, "").trim())
      .filter((title) => title !== ""),
  );

const task10: Task = {
  id: 10,
  prompt:
    "Which tasks tagged q4 are still open? End your reply with one line `ANSWER: <titles>`, giving their exact titles separated by commas.",
  fixture: "task-10.json",
  score({ start, answer }) {
    if (answer === null) return fail("no ANSWER line");
    const expected = start.filter((t) => !t.done && t.tags.includes(Q4)).map((t) => t.title);
    const given = titlesOf(answer);
    const missed = expected.find((title) => !given.has(title));
    if (missed !== undefined) return fail(`the answer misses "${missed}"`);
    const extra = [...given].find((title) => !expected.includes(title));
    if (extra !== undefined) return fail(`the answer adds "${extra}"`);
    return PASS;
  },
};

export const TASKS: readonly Task[] = [task2, task9, task10];

export const taskIds = (): number[] => TASKS.map((t) => t.id);

export const taskById = (id: number): Task | undefined => TASKS.find((t) => t.id === id);

const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));

export const fixturePath = (task: Task): string => `${FIXTURES}${task.fixture}`;

export async function loadFixture(task: Task): Promise<Todo[]> {
  return Store.parse(JSON.parse(await readFile(fixturePath(task), "utf8")));
}
