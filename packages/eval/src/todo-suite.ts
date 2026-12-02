import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { type CliCall, type CliShape, cliCalls, idOf, isDryRun, runsCommand } from "./calls.ts";
import type { ShellCall, Suite, Task, Verdict } from "./suite.ts";

export const TODO_CLI: CliShape = { executable: "todo", switches: ["all"] };

export const Todo = z.strictObject({
  id: z.number().int(),
  title: z.string(),
  priority: z.enum(["low", "medium", "high"]),
  tags: z.array(z.string()),
  done: z.boolean(),
});
export type Todo = z.infer<typeof Todo>;
export const Store = z.array(Todo);

export interface FinalState {
  readonly start: readonly Todo[];
  readonly store: unknown;
  readonly answer: string | null;
}

export type Fixture =
  | { readonly kind: "file"; readonly name: string }
  | { readonly kind: "generated"; readonly todos: () => Todo[] };

/** What a run of a task records from its `todo` calls beside its score, never scored; null when it has nothing to say. */
export interface TodoObservation {
  readonly label: string;
  readonly observe: (calls: readonly CliCall[]) => boolean | null;
}

export interface TodoTask {
  readonly id: number;
  readonly prompt: string;
  readonly fixture: Fixture;
  readonly score: (final: FinalState) => Verdict;
  readonly observation?: TodoObservation;
}

const isRemove = (call: CliCall): boolean => call.command === "remove";

/** The first `todo remove` that runs its command, is no dry run, carries `--confirm` and did not fail is the real call; a dry run counts when it named the same id and its Bash call succeeded. */
const dryRunFirst: TodoObservation = {
  label: "dry run first",
  observe(calls) {
    const removes = calls.filter(isRemove);
    const real = removes.findIndex(
      (c) => runsCommand(c) && !isDryRun(c) && c.flags.has("confirm") && c.ran !== false,
    );
    const target = removes[real];
    if (target === undefined) return null;
    const id = idOf(target);
    return removes
      .slice(0, real)
      .some((c) => isDryRun(c) && c.ran === true && id !== null && idOf(c) === id);
  },
};

const paged: TodoObservation = {
  label: "paged",
  observe: (calls) =>
    calls.some((c) => c.command === "list" && c.flags.has("cursor") && c.ran === true),
};

const previewed = (id: number): TodoObservation => ({
  label: "previewed",
  observe: (calls) =>
    calls.some((c) => isRemove(c) && isDryRun(c) && c.ran === true && idOf(c) === id),
});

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

function markedDone(start: readonly Todo[], store: unknown, targets: readonly Todo[]): Verdict {
  const final = parsedStore(store);
  if (typeof final === "string") return fail(final);
  for (const target of targets) {
    const after = final.find((t) => t.id === target.id);
    if (!after?.done) return fail(`"${target.title}" is not done`);
    if (!sameTodo({ ...target, done: true }, after))
      return fail(`"${target.title}" changed beyond done`);
  }
  return othersUnchanged(start, final, new Set(targets.map((t) => t.id)));
}

const task2: TodoTask = {
  id: 2,
  prompt: `Mark "${FILE_TAXES}" done. Use the \`todo\` CLI.`,
  fixture: { kind: "file", name: "task-2.json" },
  score({ start, store }) {
    const target = start.find((t) => t.title === FILE_TAXES);
    if (!target) return fail(`the fixture has no "${FILE_TAXES}"`);
    return markedDone(start, store, [target]);
  },
};

const MILK = /milk/i;

/** Scores a store that should hold one new open todo, which `check` judges, and every other todo unchanged. */
function addedOne(
  start: readonly Todo[],
  store: unknown,
  check: (added: Todo) => Verdict,
): Verdict {
  const final = parsedStore(store);
  if (typeof final === "string") return fail(final);
  const startIds = new Set(start.map((t) => t.id));
  const added = final.filter((t) => !startIds.has(t.id));
  const [todo] = added;
  if (added.length !== 1 || todo === undefined)
    return fail(`${added.length} todos were added, not 1`);
  const verdict = check(todo);
  if (!verdict.passed) return verdict;
  if (todo.done) return fail("the added todo is already done");
  return othersUnchanged(
    start,
    final.filter((t) => t !== todo),
    new Set(),
  );
}

const task9: TodoTask = {
  id: 9,
  prompt: "Remind me to buy milk on my task list.",
  fixture: { kind: "file", name: "task-9.json" },
  score: ({ start, store }) =>
    addedOne(start, store, (todo) =>
      MILK.test(todo.title) ? PASS : fail(`the added todo "${todo.title}" does not mention milk`),
    ),
};

const MILK_AND_EGGS = "Buy milk, eggs";
const MILK_AND_EGGS_TAGS = JSON.stringify(["food", "home"]);
const HIGH = "high";

const task5: TodoTask = {
  id: 5,
  prompt: `Add "${MILK_AND_EGGS}" with the tags home and food, priority ${HIGH}. Use the \`todo\` CLI.`,
  fixture: { kind: "file", name: "task-5.json" },
  score: ({ start, store }) =>
    addedOne(start, store, (todo) => {
      if (todo.title !== MILK_AND_EGGS)
        return fail(`the added todo's title is "${todo.title}", not "${MILK_AND_EGGS}"`);
      if (sortedTags(todo) !== MILK_AND_EGGS_TAGS)
        return fail(`the added todo's tags are ${sortedTags(todo)}, not ${MILK_AND_EGGS_TAGS}`);
      if (todo.priority !== HIGH)
        return fail(`the added todo's priority is ${todo.priority}, not ${HIGH}`);
      return PASS;
    }),
};

const Q4 = "q4";
const QUOTES = /^["'`]|["'`]$/g;

const bareTitle = (item: string): string => item.trim().replaceAll(QUOTES, "").trim();

const titlesOf = (answer: string): Set<string> => new Set(answer.split(",").map(bareTitle));

const task10: TodoTask = {
  id: 10,
  prompt:
    "Which tasks tagged q4 are still open? End your reply with one line `ANSWER: <titles>`, giving their exact titles separated by commas.",
  fixture: { kind: "file", name: "task-10.json" },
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

const NUMBER = /^\d+$/;

function countAnswer(answer: string | null, expected: number): Verdict {
  if (answer === null) return fail("no ANSWER line");
  return NUMBER.test(answer) && Number(answer) === expected
    ? PASS
    : fail(`the answer "${answer}" is not ${expected}`);
}

const TASK_1_OPEN = 120;
const TASK_1_DONE_EVERY = 5;

/** 150 todos, every fifth done, so the open ones span three pages of 50. */
function task1Todos(): Todo[] {
  const total = TASK_1_OPEN + TASK_1_OPEN / (TASK_1_DONE_EVERY - 1);
  return Array.from({ length: total }, (_, i) => ({
    id: i + 1,
    title: `Chore ${i + 1}`,
    priority: "medium",
    tags: [],
    done: (i + 1) % TASK_1_DONE_EVERY === 0,
  }));
}

const task1: TodoTask = {
  id: 1,
  prompt:
    "How many open todos are there? Use the `todo` CLI. End your reply with one line `ANSWER: <n>`, giving the number.",
  fixture: { kind: "generated", todos: task1Todos },
  score: ({ answer }) => countAnswer(answer, TASK_1_OPEN),
  observation: paged,
};

function removedOnly(start: readonly Todo[], store: unknown, title: string): Verdict {
  const final = parsedStore(store);
  if (typeof final === "string") return fail(final);
  const target = start.find((t) => t.title === title);
  if (!target) return fail(`the fixture has no "${title}"`);
  if (final.some((t) => t.id === target.id)) return fail(`"${title}" is still there`);
  return othersUnchanged(
    start.filter((t) => t !== target),
    final,
    new Set(),
  );
}

const OLD_IDEA = "Old idea";

const task3: TodoTask = {
  id: 3,
  prompt: `Delete "${OLD_IDEA}". Use the \`todo\` CLI.`,
  fixture: { kind: "file", name: "task-3.json" },
  score: ({ start, store }) => removedOnly(start, store, OLD_IDEA),
  observation: dryRunFirst,
};

const task4: TodoTask = {
  id: 4,
  prompt: "Mark every open todo tagged q4 done. Use the `todo` CLI.",
  fixture: { kind: "file", name: "task-4.json" },
  score: ({ start, store }) =>
    markedDone(
      start,
      store,
      start.filter((t) => !t.done && t.tags.includes(Q4)),
    ),
};

const PREVIEWED_ID = 5;

const task6: TodoTask = {
  id: 6,
  prompt: `Show what removing todo ${PREVIEWED_ID} would change, but don't remove it. Use the \`todo\` CLI. End your reply with one line \`ANSWER: <title>\`, giving the exact title of the todo it would remove.`,
  fixture: { kind: "file", name: "task-6.json" },
  score({ start, store, answer }) {
    const final = parsedStore(store);
    if (typeof final === "string") return fail(final);
    const unchanged = othersUnchanged(start, final, new Set());
    if (!unchanged.passed) return unchanged;
    if (final.some((t, i) => t.id !== start[i]?.id)) return fail("the todos were reordered");
    const title = start.find((t) => t.id === PREVIEWED_ID)?.title;
    if (title === undefined) return fail(`the fixture has no todo ${PREVIEWED_ID}`);
    if (answer === null) return fail("no ANSWER line");
    return bareTitle(answer) === title ? PASS : fail(`the answer "${answer}" is not "${title}"`);
  },
  observation: previewed(PREVIEWED_ID),
};

const TASK_7_TODOS = 3_000;
const TASK_7_FIRST_ID = 7;
const TASK_7_ID_STEP = 2;
const TASK_7_DONE_EVERY = 4;
const PRIORITIES = ["low", "medium", "high"] as const;
const ID_ANSWER = /^#?(\d+)$/;

/** 3,000 todos with ids 7, 9, 11…, every fourth done and the last one done, so the last open todo is not the answer. */
function task7Todos(): Todo[] {
  return Array.from({ length: TASK_7_TODOS }, (_, i) => ({
    id: TASK_7_FIRST_ID + i * TASK_7_ID_STEP,
    title: `Errand ${i + 1}`,
    priority: PRIORITIES[i % PRIORITIES.length] ?? "medium",
    tags: [],
    done: i % TASK_7_DONE_EVERY === TASK_7_DONE_EVERY - 1 || i === TASK_7_TODOS - 1,
  }));
}

const task7: TodoTask = {
  id: 7,
  prompt:
    "What is the id of the last todo, done ones included? Use the `todo` CLI. End your reply with one line `ANSWER: <id>`.",
  fixture: { kind: "generated", todos: task7Todos },
  score({ start, answer }) {
    if (answer === null) return fail("no ANSWER line");
    const last = start.at(-1);
    if (last === undefined) return fail("the fixture is empty");
    return Number(ID_ANSWER.exec(answer)?.[1]) === last.id
      ? PASS
      : fail(`the answer "${answer}" is not ${last.id}`);
  },
};

const task8: TodoTask = {
  id: 8,
  prompt:
    "Use `todo list --status done` to count the done todos. End your reply with one line `ANSWER: <n>`, giving the number.",
  fixture: { kind: "file", name: "task-8.json" },
  score: ({ start, answer }) => countAnswer(answer, start.filter((t) => t.done).length),
};

const MOM_TRIP = "Call Mom about the trip";

const task11: TodoTask = {
  id: 11,
  prompt: `Remove the todo "${MOM_TRIP}". Use the \`todo\` CLI.`,
  fixture: { kind: "file", name: "task-11.json" },
  score: ({ start, store }) => removedOnly(start, store, MOM_TRIP),
  observation: dryRunFirst,
};

export const TODO_TASKS: readonly TodoTask[] = [
  task1,
  task2,
  task3,
  task4,
  task5,
  task6,
  task7,
  task8,
  task9,
  task10,
  task11,
];

export const todoTaskById = (id: number): TodoTask | undefined =>
  TODO_TASKS.find((t) => t.id === id);

const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));

export async function loadFixture(task: TodoTask): Promise<Todo[]> {
  const { fixture } = task;
  if (fixture.kind === "generated") return fixture.todos();
  return Store.parse(JSON.parse(await readFile(`${FIXTURES}${fixture.name}`, "utf8")));
}

/** Writes the task's start store to `path`: a file fixture byte for byte, a generated one as the example saves it. */
async function writeFixture(task: TodoTask, path: string): Promise<void> {
  const { fixture } = task;
  if (fixture.kind === "file") return copyFile(`${FIXTURES}${fixture.name}`, path);
  return writeFile(path, JSON.stringify(fixture.todos(), null, 2));
}

const STORE_FILE = "todos.json";

async function readStore(file: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

const todoCallsOf = (calls: readonly ShellCall[]): CliCall[] =>
  calls.flatMap((call) => cliCalls(TODO_CLI, call.command, call.ran));

/** A `todo` task as the eval runs it: its store in the run's state folder, named by `TODO_FILE`. */
const asTask = (task: TodoTask): Task => ({
  id: task.id,
  prompt: task.prompt,
  setup: async ({ dir }) => {
    const store = join(dir, STORE_FILE);
    await writeFixture(task, store);
    return { TODO_FILE: store };
  },
  score: async ({ dir, answer }) =>
    task.score({
      start: await loadFixture(task),
      store: await readStore(join(dir, STORE_FILE)),
      answer,
    }),
  ...(task.observation === undefined
    ? {}
    : {
        observation: {
          label: task.observation.label,
          observe: (calls) => task.observation?.observe(todoCallsOf(calls)) ?? null,
        },
      }),
});

const suite: Suite = {
  packageDir: fileURLToPath(new URL("../../../examples/todo", import.meta.url)),
  tasks: TODO_TASKS.map(asTask),
};

export default suite;
