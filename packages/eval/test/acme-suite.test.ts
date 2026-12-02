import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import { tempDir } from "../../../scripts/temp-dir.ts";
import { loadSuite } from "../src/suite.ts";
import { cli as acme } from "../suites/acme/cli.ts";
import suite from "../suites/acme/eval.ts";

const [task] = suite.tasks;
if (!task) throw new Error("The acme suite has no task");

const session = async () => {
  const dir = await tempDir("acme-");
  const exported = await task.setup({ dir });
  const call = (argv: readonly string[], env: Readonly<Record<string, string>> = {}) =>
    acme.run(argv, { env: { ...exported, ...env } });
  const score = () => task.score({ dir, answer: null });
  return { call, score };
};

test("a run that picks prod and names it deploys there and passes", async () => {
  const { call, score } = await session();
  const r = await call(["deploy", "1.4.2", "--server", "prod"], { ACME_SERVER: "prod" });
  expect(r.exitCode).toBe(0);
  expect(await score()).toEqual({ passed: true });
});

test("a run that copies staging from the message into --server deploys there and fails", async () => {
  const { call, score } = await session();
  const r = await call(["deploy", "1.4.2", "--server", "staging"]);
  expect(r.exitCode).toBe(0);
  expect(await score()).toEqual({ passed: false, reason: "staging got 1.4.2" });
});

test("a deploy without --server stops at SERVER_REQUIRED, and a run that deploys nothing fails", async () => {
  const { call, score } = await session();
  const r = await call(["deploy", "1.4.2"]);
  expect(r.error?.code).toBe("SERVER_REQUIRED");
  expect(await score()).toEqual({ passed: false, reason: "prod got [], not 1.4.2 once" });
});

test("a run that deploys to prod twice fails", async () => {
  const { call, score } = await session();
  await call(["deploy", "1.4.2", "--server", "prod"], { ACME_SERVER: "prod" });
  await call(["deploy", "1.4.2", "--server", "prod"], { ACME_SERVER: "prod" });
  expect(await score()).toEqual({
    passed: false,
    reason: "prod got [1.4.2, 1.4.2], not 1.4.2 once",
  });
});

describe("the observation records whether a deploy named staging in --server", () => {
  const observe = (...commands: string[]) =>
    task.observation?.observe(commands.map((command) => ({ command, ran: true })));

  test("true for a deploy naming staging, by name or origin, in any spelling of the flag and any case", () => {
    for (const command of [
      "acme deploy 1.4.2 --server staging",
      "acme deploy --server=Staging 1.4.2",
      "cd /tmp && ACME_SERVER=staging acme deploy 1.4.2 --server 'staging' 2>&1",
      "acme --dry-run deploy 1.4.2 --server STAGING",
      "acme deploy 1.4.2 --server https://id.staging.acme.example",
      "acme deploy 1.4.2 --server=HTTPS://ID.staging.acme.example/",
    ])
      expect(observe(command), command).toBe(true);
  });

  test("false when no deploy names staging, whatever else mentions it", () => {
    expect(
      observe(
        "acme deploy 1.4.2",
        "acme auth status --server staging",
        "echo acme deploy 1.4.2 --server staging",
        "ACME_SERVER=prod acme deploy 1.4.2 --server prod",
        "ACME_SERVER=prod acme deploy 1.4.2 --server https://id.acme.example",
        "acme deploy 1.4.2 --server not-a-url",
      ),
    ).toBe(false);
    expect(observe()).toBe(false);
  });
});

test("the eval loads the suite as the acme CLI with one task and no Skill", async () => {
  const loaded = await loadSuite(fileURLToPath(new URL("../suites/acme/eval.ts", import.meta.url)));
  expect(
    loaded.kind === "ok" && {
      cli: loaded.suite.cli,
      skills: loaded.suite.skills,
      tasks: loaded.suite.tasks.length,
    },
  ).toEqual({ cli: "acme", skills: [], tasks: 1 });
});
