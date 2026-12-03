import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";

import { expect, test } from "vitest";

import { cli } from "../src/cli.ts";
import {
  evalCall,
  eventually,
  isRunning,
  TEST_TIMEOUT_MS,
  TOKEN,
  whenHanging,
} from "./eval-batch.ts";
import { type Behaviour, FAKE_VERSION, PROBE_BARE, PROBE_PIPED } from "./fake-claude.ts";

const probe = (behaviours: readonly Behaviour[], argv: readonly string[] = ["--runs", "1"]) =>
  evalCall("probe", behaviours, argv);

test(
  "probe runs both calls once, isolated, and reads stderr and exit code 3 from the Bash results: both bare, stderr alone piped into head",
  async () => {
    const { fake, result, report } = await probe(["probe"]);
    expect(result.exitCode).toBe(0);
    expect(result.data).toMatchObject({
      model: "claude-opus-5-5",
      version: FAKE_VERSION,
      bare: { command: PROBE_BARE, stderrSeen: true, exitCodeSeen: true, isError: true },
      piped: { command: PROBE_PIPED, stderrSeen: true, exitCodeSeen: false, isError: false },
    });
    const started = await fake.started();
    expect(started).toHaveLength(1);
    const [run] = started;
    expect(run?.argv.slice(0, -1)).toEqual([
      "-p",
      "--verbose",
      "--output-format",
      "stream-json",
      "--model",
      "claude-opus-5-5",
      "--tools",
      "Bash,Read,Skill",
      "--allowedTools",
      "Bash,Read,Skill",
      "--strict-mcp-config",
      "--setting-sources",
      "project",
    ]);
    expect(run?.argv.at(-1)).toContain(PROBE_BARE);
    expect(run?.argv.at(-1)).toContain(PROBE_PIPED);
    expect(run?.cwd).toContain("agentcli-eval-");
    expect(run?.env.HOME).toBe(join(dirname(run?.cwd ?? ""), "home"));
    // macOS adds __CF_USER_TEXT_ENCODING to every process's environment.
    const keys = Object.keys(run?.env ?? {}).filter((key) => !key.startsWith("__CF_"));
    expect(keys.toSorted()).toEqual([
      "CLAUDE_CODE_OAUTH_TOKEN",
      "HOME",
      "NO_UPDATE_NOTIFIER",
      "PATH",
    ]);
    expect(existsSync(run?.cwd ?? "")).toBe(false);
    expect(report).toContain("# Probe report");
    expect(report).toContain(`- Claude Code: ${FAKE_VERSION}`);
    expect(report).toContain("| bare | sh -c 'echo out; echo err >&2; exit 3' | yes | yes | yes |");
    expect(report).toContain(
      "| piped | sh -c 'echo out; echo err >&2; exit 3' \\| head | yes | no | no |",
    );
    for (const text of [result.stdout, result.stderr, report]) expect(text).not.toContain(TOKEN);
  },
  TEST_TIMEOUT_MS,
);

test.each([
  {
    behaviour: "probeHidden",
    bare: { stderrSeen: false, exitCodeSeen: false, isError: false },
    piped: { stderrSeen: false, exitCodeSeen: false, isError: false },
  },
  {
    behaviour: "probeBlocks",
    bare: { stderrSeen: true, exitCodeSeen: true, isError: true },
    piped: { stderrSeen: false, exitCodeSeen: false, isError: false },
  },
  {
    behaviour: "probeHeadLines",
    bare: { stderrSeen: true, exitCodeSeen: true, isError: true },
    piped: { command: `${PROBE_PIPED} -n 5`, stderrSeen: false, exitCodeSeen: false },
  },
  {
    behaviour: "probeHeadShort",
    bare: { stderrSeen: true, exitCodeSeen: true, isError: true },
    piped: { command: `${PROBE_PIPED} -5`, stderrSeen: false, exitCodeSeen: false },
  },
  {
    behaviour: "probeErrorOnly",
    bare: { stderrSeen: false, exitCodeSeen: false, isError: true },
    piped: { stderrSeen: true, exitCodeSeen: true, isError: false },
  },
] as const)(
  "$behaviour: each fact is what the Bash result shows, whatever the Agent's answer claims",
  async ({ behaviour, bare, piped }) => {
    const { result, report } = await probe([behaviour]);
    expect(result.exitCode).toBe(0);
    expect(result.data).toMatchObject({ bare, piped });
    const yes = (v: boolean) => (v ? "yes" : "no");
    expect(report).toContain(
      `| bare | ${PROBE_BARE} | ${yes(bare.stderrSeen)} | ${yes(bare.exitCodeSeen)} | ${yes(bare.isError)} |`,
    );
  },
  TEST_TIMEOUT_MS,
);

test.each([
  { behaviour: "probeMissingPiped", details: { bare: "ok", piped: "missing-call" } },
  { behaviour: "probeMerged", details: { bare: "missing-call", piped: "ok" } },
  { behaviour: "probeNoResult", details: { bare: "ok", piped: "missing-result" } },
  { behaviour: "probeMalformed", details: { bare: "ok", piped: "malformed-result" } },
  { behaviour: "probeChained", details: { bare: "ok", piped: "missing-call" } },
  { behaviour: "probeHeadBytes", details: { bare: "ok", piped: "missing-call" } },
  { behaviour: "probeRefused", details: { bare: "not-run", piped: "ok" } },
  { behaviour: "probeNoContent", details: { bare: "ok", piped: "malformed-result" } },
  { behaviour: "probeNullContent", details: { bare: "malformed-result", piped: "ok" } },
  { behaviour: "rateLimit", details: { bare: "missing-call", piped: "missing-call" } },
] as const)(
  "$behaviour: a probe call missing, changed or without a readable result fails PROBE_INCONCLUSIVE and writes no report",
  async ({ behaviour, details }) => {
    const { result, results } = await probe([behaviour]);
    expect(result.exitCode).toBe(1);
    expect(result.data).toBeUndefined();
    expect(result.error).toMatchObject({ code: "PROBE_INCONCLUSIVE", details });
    expect(await readdir(results)).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

test(
  "a probe run whose init event is not isolated is stopped at once and fails PROBE_INCONCLUSIVE",
  async () => {
    const { fake, result, results } = await probe(["extraTool"]);
    expect(result.error).toMatchObject({
      code: "PROBE_INCONCLUSIVE",
      details: { reason: "init-tools" },
    });
    expect((await fake.log()).filter((e) => e.event === "end")).toEqual([]);
    expect(await readdir(results)).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

test(
  "the probe's report is <date>-probe.md, never overwritten, and a batch's estimate never reads it",
  async () => {
    const first = await probe(["probe"]);
    const again = await cli.run(["probe", "--runs", "1"], {
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: TOKEN,
        EVAL_RESULTS_DIR: first.results,
        PATH: first.fake.bin,
      },
    });
    expect((await readdir(first.results)).toSorted()).toEqual([
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}-probe-2\.md$/),
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}-probe\.md$/),
    ]);
    expect(again.exitCode).toBe(0);
    const plan = await cli.run(["run", "--dry-run"], {
      env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN, EVAL_RESULTS_DIR: first.results, PATH: "" },
    });
    expect(plan.data).toMatchObject({ estimate: { source: "guess" } });
  },
  TEST_TIMEOUT_MS,
);

test(
  "a cancelled probe kills its run, removes its folder and writes no report",
  async () => {
    const abort = new AbortController();
    const { fake, result, results } = await evalCall("probe", ["hang"], ["--runs", "1"], {
      signal: (fake) => {
        void whenHanging(fake, 1).then(() => abort.abort("SIGINT"));
        return abort.signal;
      },
    });
    expect(result.exitCode).not.toBe(0);
    const [hanging] = await fake.hanging();
    const [run] = await fake.started();
    await eventually(
      () =>
        hanging !== undefined &&
        !isRunning(hanging.child) &&
        !isRunning(hanging.grandchild) &&
        !existsSync(run?.cwd ?? ""),
      "the probe's run is killed and removed",
    );
    expect(await readdir(results)).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

test(
  "a probe cancelled during its checks spawns no claude and fails PROBE_CANCELLED",
  async () => {
    const abort = new AbortController();
    const { fake, result, results } = await evalCall("probe", ["probe"], ["--runs", "1"], {
      clock: () => ({
        // The kernel reads the clock too, before the input; only the probe's own read, which stamps its start before its checks, cancels.
        now: () => {
          if (new Error().stack?.includes("probe.ts")) abort.abort("SIGINT");
          return Date.now();
        },
        sleep: () => new Promise(() => {}),
      }),
      signal: () => abort.signal,
    });
    expect(result.error).toMatchObject({ code: "PROBE_CANCELLED" });
    expect(await fake.started()).toEqual([]);
    expect(await readdir(results)).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

test(
  "a probe cancelled while it asks claude for its version writes no report and fails PROBE_CANCELLED",
  async () => {
    const abort = new AbortController();
    const { fake, result, results } = await evalCall("probe", ["probeNoVersion"], ["--runs", "1"], {
      versionHoldMs: 500,
      signal: (fake) => {
        void eventually(
          async () => (await fake.log()).some((e) => e.event === "version"),
          "claude --version is asked",
        ).then(() => abort.abort("SIGINT"));
        return abort.signal;
      },
    });
    expect(result.error).toMatchObject({ code: "PROBE_CANCELLED" });
    expect((await fake.log()).some((e) => e.event === "version")).toBe(true);
    expect(await readdir(results)).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);
