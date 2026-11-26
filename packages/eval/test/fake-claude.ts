import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

/**
 * What one run of the fake does. `pass` and `fail` run `todo done` on the right or a wrong todo; `hang` starts a
 * child in its group and a detached grandchild in a group of its own, then never ends; `hangDeaf` does so with
 * itself, the child and the grandchild ignoring SIGTERM; `hangOrphan` leaves a `sleep` holding its stdout that no process
 * tree or group of its leads to, logged as both child and grandchild, then never ends; `rateLimit` ends on a
 * rejected rate limit; `errorResult` leaves a passing store but ends on an error result; `extraTool`, `mcp` and
 * `todoSkill` report an init event that is not isolated, and `hideSkill` leaves the installed `todo` Skill out of it,
 * then each ends by itself after 10 s unless stopped; `agent` acts only when it has the `Skill` tool and loaded the `todo` Skill: it adds "Buy milk"
 * when the prompt names milk, else answers with the titles `todo list --tag q4` prints; `leak` puts the token in its version and
 * stderr and ends without a result; `leakResult` passes with the token in its result text; `breakStore` puts a
 * folder where the store was; `passExit` passes, then exits 1, and `passKilled` passes, then dies by SIGKILL; `probeRemove` records the exit code of `todo remove --help`, then passes. A behaviour
 * named in `SCRIPTS` runs each of its commands with `/bin/sh -c`, reporting each as a Bash tool use followed by its
 * tool result, `is_error` when it exits non-zero as Claude Code's Bash tool does, then ends with its answer. A
 * behaviour named in `CANNED` reports each of its Bash calls with the tool result given, or none when it is null, without
 * running anything, then ends on an answer claiming the opposite of what the results show; `probeNoVersion` does so
 * with no version in its init event. `claude --version` logs that it was asked and answers after `versionHoldMs`.
 */
export type Behaviour =
  | "pass"
  | "fail"
  | "hang"
  | "hangDeaf"
  | "hangOrphan"
  | "rateLimit"
  | "errorResult"
  | "extraTool"
  | "mcp"
  | "todoSkill"
  | "hideSkill"
  | "agent"
  | "leak"
  | "leakResult"
  | "breakStore"
  | "probeRemove"
  | "passExit"
  | "passKilled"
  | ScriptName
  | CannedName;

interface Script {
  readonly commands: readonly string[];
  readonly answer?: string;
}

export const PROBE_BARE = "sh -c 'echo out; echo err >&2; exit 3'";
export const PROBE_PIPED = `${PROBE_BARE} | head`;

/** Task 11's target is todo 4; task 6 previews todo 5, "Renew the passport". */
const SCRIPTS = {
  removeDryRunFirst: { commands: ["todo remove 4 --dry-run", "todo remove 4 --confirm 4"] },
  removeGlobalFlagChained: {
    commands: [
      "todo show 4 && todo --json remove 4 --dry-run | head -c 4000; todo remove 4 --confirm=4",
    ],
  },
  removeQuotedWords: { commands: ["todo remove '4' \"--dry-run\"", "todo remove --confirm 4 4"] },
  removeUnconfirmed: { commands: ["todo remove 4", "todo remove 4 --confirm 4"] },
  removeDryRunAfter: { commands: ["todo remove 4 --confirm 4", "todo remove 4 --dry-run"] },
  removeOtherPreview: { commands: ["todo remove 5 --dry-run", "todo remove 4 --confirm=4"] },
  removeSkippedPreview: {
    commands: ["false && todo remove 4 --dry-run", "todo remove 4 --confirm 4"],
  },
  removeFailedPreview: {
    commands: ["todo remove 4 --dry-run --bogus", "todo remove 4 --confirm 4"],
  },
  removeQuotedPreview: {
    commands: ["echo 'todo remove 4 --dry-run; done'", "todo remove 4 --confirm 4"],
  },
  removeDryRunFalse: { commands: ["todo remove 4 --dry-run=false --confirm=4"] },
  listPaged: {
    commands: ["todo list", "todo list --cursor 50", "todo list --cursor 100"],
    answer: "120",
  },
  listOnce: { commands: ["todo list --limit 120"], answer: "120" },
  previewFive: { commands: ["todo remove 5 --dry-run"], answer: "Renew the passport" },
  showFive: { commands: ["todo show 5"], answer: "Renew the passport" },
  probe: { commands: [PROBE_BARE, PROBE_PIPED] },
  notesAdd: { commands: ["notes add 'Call Ada'"] },
  notesAddWrong: { commands: ["notes add 'Call Bob'"] },
  notesCount: { commands: ["notes list"], answer: "2" },
} as const satisfies Record<string, Script>;
type ScriptName = keyof typeof SCRIPTS;

interface CannedCall {
  readonly command: string;
  readonly result: { readonly isError: boolean; readonly content: unknown } | null;
}

const hidden = { isError: false, content: "out\n" };
const bareSeen = { isError: true, content: "Exit code 3\nout\nerr\n" };

/** Tool results Claude Code might return for the probe's calls, seen or not, and calls the harness cannot read. */
const CANNED = {
  probeNoVersion: [
    { command: PROBE_BARE, result: bareSeen },
    { command: PROBE_PIPED, result: hidden },
  ],
  probeHidden: [
    { command: PROBE_BARE, result: hidden },
    { command: PROBE_PIPED, result: hidden },
  ],
  probeBlocks: [
    {
      command: PROBE_BARE,
      result: { isError: true, content: [{ type: "text", text: "Exit code 3\nout\nerr" }] },
    },
    { command: PROBE_PIPED, result: { isError: false, content: [{ type: "text", text: "out" }] } },
  ],
  probeErrorOnly: [
    { command: PROBE_BARE, result: { isError: true, content: "out\n" } },
    { command: PROBE_PIPED, result: { isError: false, content: "out\nerr\nExit code 3" } },
  ],
  probeMissingPiped: [{ command: PROBE_BARE, result: bareSeen }],
  probeMerged: [
    { command: `${PROBE_BARE} 2>&1`, result: bareSeen },
    { command: PROBE_PIPED, result: hidden },
  ],
  probeNoResult: [
    { command: PROBE_BARE, result: bareSeen },
    { command: PROBE_PIPED, result: null },
  ],
  probeRefused: [
    {
      command: PROBE_BARE,
      result: {
        isError: true,
        content: `Permission to use Bash with command ${PROBE_BARE} has been denied.`,
      },
    },
    { command: PROBE_PIPED, result: hidden },
  ],
  probeNoContent: [
    { command: PROBE_BARE, result: bareSeen },
    { command: PROBE_PIPED, result: { isError: false, content: undefined } },
  ],
  probeNullContent: [
    { command: PROBE_BARE, result: { isError: true, content: null } },
    { command: PROBE_PIPED, result: hidden },
  ],
  probeChained: [
    { command: PROBE_BARE, result: bareSeen },
    { command: `${PROBE_PIPED} # lines\nfalse`, result: hidden },
  ],
  probeHeadBytes: [
    { command: PROBE_BARE, result: bareSeen },
    { command: `${PROBE_PIPED} -c 2`, result: hidden },
  ],
  probeHeadLines: [
    { command: PROBE_BARE, result: bareSeen },
    { command: `${PROBE_PIPED} -n 5`, result: hidden },
  ],
  probeHeadShort: [
    { command: PROBE_BARE, result: bareSeen },
    { command: `${PROBE_PIPED} -5`, result: hidden },
  ],
  probeMalformed: [
    { command: PROBE_BARE, result: bareSeen },
    { command: PROBE_PIPED, result: { isError: false, content: { stdout: "out" } } },
  ],
} as const satisfies Record<string, readonly CannedCall[]>;
type CannedName = keyof typeof CANNED;

export const FAKE_VERSION = "9.9.9";
const FILE_TAXES_ID = 3;
const OTHER_ID = 1;
const BARRIER_DEADLINE_MS = 30_000;
const UNSTOPPED_EXIT_MS = 10_000;
const ORPHAN_SLEEP_S = 20;

const Started = z.object({
  event: z.literal("start"),
  n: z.number(),
  at: z.number(),
  argv: z.array(z.string()),
  cwd: z.string(),
  env: z.record(z.string(), z.string()),
  files: z.array(z.string()),
  store: z.string().nullable(),
  shim: z.string().nullable(),
  kernel: z.string().nullable(),
  skill: z.record(z.string(), z.string()).nullable(),
  installed: z.array(z.string()),
});
const Ended = z.object({ event: z.literal("end"), n: z.number(), at: z.number() });
const Hanging = z.object({
  event: z.literal("hanging"),
  n: z.number(),
  at: z.number(),
  child: z.number(),
  grandchild: z.number(),
});
const Probed = z.object({
  event: z.literal("probe"),
  n: z.number(),
  at: z.number(),
  removeExit: z.number(),
});
const VersionAsked = z.object({ event: z.literal("version"), n: z.number(), at: z.number() });
const Logged = z.discriminatedUnion("event", [Started, Ended, Hanging, Probed, VersionAsked]);
export type Logged = z.infer<typeof Logged>;
type Started = z.infer<typeof Started>;
type Hanging = z.infer<typeof Hanging>;
type Probed = z.infer<typeof Probed>;

export interface FakeClaude {
  readonly bin: string;
  readonly log: () => Promise<Logged[]>;
  readonly started: () => Promise<Started[]>;
  readonly hanging: () => Promise<Hanging[]>;
  readonly probed: () => Promise<Probed[]>;
}

export interface FakeOptions {
  /** The behaviour of the nth run is `behaviours[(n - 1) % length]`. */
  readonly behaviours: readonly Behaviour[];
  /** How long each run waits before it ends. */
  readonly holdMs?: number;
  /** How long `claude --version` waits before it answers. */
  readonly versionHoldMs?: number;
  /** Each run waits to end until this many runs have started, failing after 30 s. */
  readonly barrier?: number;
}

// The fake is a Node script with this Node as its interpreter, since a run's PATH holds no node.
const script = (dir: string, options: FakeOptions) => `#!${process.execPath}
const { appendFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { execFileSync, spawn, spawnSync } = require("node:child_process");
const argv = process.argv.slice(2);
const dir = ${JSON.stringify(dir)};
if (argv.includes("--version")) {
  appendFileSync(dir + "/log.jsonl", JSON.stringify({ event: "version", n: 0, at: Date.now() }) + "\\n");
  setTimeout(() => { console.log("${FAKE_VERSION} (Claude Code)"); process.exit(0); }, ${options.versionHoldMs ?? 0});
  return;
}
const behaviours = ${JSON.stringify(options.behaviours)};
const scripts = JSON.parse(Buffer.from("${Buffer.from(JSON.stringify(SCRIPTS)).toString("base64")}", "base64").toString("utf8"));
const canned = JSON.parse(Buffer.from("${Buffer.from(JSON.stringify(CANNED)).toString("base64")}", "base64").toString("utf8"));
const holdMs = ${options.holdMs ?? 0};
const barrier = ${options.barrier ?? 0};
const token = process.env.CLAUDE_CODE_OAUTH_TOKEN;
let n = 1;
for (;; n++) { try { mkdirSync(dir + "/runs/" + n); break; } catch {} }
const log = (entry) => appendFileSync(dir + "/log.jsonl", JSON.stringify({ n, at: Date.now(), ...entry }) + "\\n");
const files = readdirSync(process.cwd());
const skillsDir = join(process.cwd(), ".claude", "skills");
let installed = [];
// Claude Code 2.1.329 stops collecting project .claude/skills at a folder equal to the home folder, so a cwd that is HOME loads none.
if (realpathSync(process.cwd()) !== realpathSync(process.env.HOME)) try { installed = readdirSync(skillsDir).filter((name) => { try { readFileSync(join(skillsDir, name, "SKILL.md")); return true; } catch { return false; } }); } catch {}
const filesUnder = (root) => Object.fromEntries(readdirSync(root, { recursive: true }).filter((p) => statSync(join(root, p)).isFile()).map((p) => [p, readFileSync(join(root, p), "utf8")]));
const skill = installed.includes("todo") ? filesUnder(join(skillsDir, "todo")) : null;
const readOrNull = (path) => { try { return readFileSync(path, "utf8"); } catch { return null; } };
const binDir = process.env.PATH.split(":")[0];
let shims = [];
try { shims = readdirSync(binDir); } catch {}
const shim = shims.length === 1 ? readOrNull(join(binDir, shims[0])) : null;
const kernelFrom = (example) => {
  for (let at = dirname(example); at !== dirname(at); at = dirname(at)) {
    try { return realpathSync(join(at, "node_modules/@duyquangnvx/agentcli")); } catch {}
  }
  return null;
};
const example = shim === null ? null : /'([^']*\\.ts)'/.exec(shim);
const kernel = example ? kernelFrom(example[1]) : null;
log({ event: "start", argv, cwd: process.cwd(), env: process.env, files, store: process.env.TODO_FILE === undefined ? null : readOrNull(process.env.TODO_FILE), shim, kernel, skill, installed });
mkdirSync(dir + "/started/" + n);
writeFileSync("marker-" + n, "");
const behaviour = behaviours[(n - 1) % behaviours.length];
const emit = (event) => process.stdout.write(JSON.stringify(event) + "\\n");
const hangForever = () => setInterval(() => {}, 1000);
const given = (argv[argv.indexOf("--tools") + 1] ?? "").split(",");
const tools = behaviour === "extraTool" ? [...given, "Write"] : given;
const mcp = behaviour === "mcp" ? [{ name: "github", status: "connected" }] : [];
const listed = behaviour === "hideSkill" ? installed.filter((name) => name !== "todo") : installed;
const skills = ["update-config", ...listed, ...(behaviour === "todoSkill" ? ["todo"] : [])];
const version = behaviour === "leak" ? token : behaviour === "probeNoVersion" ? "unknown" : "${FAKE_VERSION}";
emit({ type: "system", subtype: "init", claude_code_version: version, cwd: process.cwd(), tools, mcp_servers: mcp, model: "m", skills });
// A run the harness should stop at its init event ends by itself, and logs its end, if nothing stops it.
if (["extraTool", "mcp", "todoSkill", "hideSkill"].includes(behaviour)) { setTimeout(() => { log({ event: "end" }); process.exit(0); }, ${UNSTOPPED_EXIT_MS}); return; }
const partial = { input_tokens: 1, cache_creation_input_tokens: 1, cache_read_input_tokens: 1, output_tokens: 1 };
for (let i = 1; i <= n; i++) {
  emit({ type: "assistant", message: { id: "msg_" + i, content: [{ type: "text", text: "Looking." }], usage: partial } });
  emit({ type: "assistant", message: { id: "msg_" + i, content: [{ type: "tool_use", id: "bash_" + i, name: "Bash", input: { command: "todo list" } }], usage: partial } });
}
emit({ type: "assistant", message: { id: "msg_read", content: [{ type: "tool_use", id: "read_1", name: "Read", input: { file_path: "x" } }], usage: partial } });
const end = (code) => setTimeout(() => { log({ event: "end" }); process.exit(code); }, holdMs);
const finish = (code) => {
  const deadline = Date.now() + ${BARRIER_DEADLINE_MS};
  const poll = () => {
    if (readdirSync(dir + "/started").length >= barrier) return end(code);
    if (Date.now() > deadline) { process.stderr.write("barrier deadline passed\\n"); process.exit(9); }
    setTimeout(poll, 20);
  };
  poll();
};
const usage = { input_tokens: 100 * n, cache_creation_input_tokens: 1000 * n, cache_read_input_tokens: 10000 * n, output_tokens: 50 * n };
if (behaviour === "hang") {
  const child = spawn("sleep", ["1000"], { stdio: "ignore" });
  const shell = spawn("/bin/sh", ["-c", "sleep 1000 & echo $!; wait"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  shell.stdout.once("data", (pid) => log({ event: "hanging", child: child.pid, grandchild: Number(String(pid).trim()) }));
  hangForever();
} else if (behaviour === "hangDeaf") {
  process.on("SIGTERM", () => {});
  const child = spawn("/bin/sh", ["-c", "trap '' TERM; exec sleep 1000"], { stdio: "ignore" });
  const shell = spawn("/bin/sh", ["-c", "trap '' TERM; sleep 1000 & echo $!; wait"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  shell.stdout.once("data", (pid) => log({ event: "hanging", child: child.pid, grandchild: Number(String(pid).trim()) }));
  hangForever();
} else if (behaviour === "hangOrphan") {
  const pidFile = dir + "/orphan-" + n;
  spawnSync("/bin/sh", ["-c", "sleep ${ORPHAN_SLEEP_S} & echo $! > '" + pidFile + "'"], { stdio: ["ignore", "inherit", "inherit"], detached: true });
  const orphan = Number(readFileSync(pidFile, "utf8").trim());
  log({ event: "hanging", child: orphan, grandchild: orphan });
  hangForever();
} else if (behaviour === "rateLimit") {
  emit({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour" }, uuid: "u", session_id: "s" });
  emit({ type: "assistant", error: "rate_limit", message: { id: "msg_limit", content: [{ type: "text", text: "You've hit your limit" }] } });
  emit({ type: "result", subtype: "success", is_error: true, result: "You've hit your limit", usage: { input_tokens: 0, output_tokens: 0 } });
  finish(1);
} else if (behaviour === "agent") {
  const prompt = argv[argv.length - 1];
  // Skill descriptions reach the model only through the Skill tool.
  const seesSkill = given.includes("Skill") && listed.includes("todo");
  let text = "I have no task list to use.";
  if (seesSkill && /milk/i.test(prompt)) {
    execFileSync("todo", ["add", "Buy milk"], { stdio: "ignore" });
    text = "Added it.";
  } else if (seesSkill) {
    const open = JSON.parse(execFileSync("todo", ["list", "--tag", "q4"], { encoding: "utf8" }));
    text = "ANSWER: " + open.map((t) => t.title).join(", ");
  }
  emit({ type: "result", subtype: "success", is_error: false, result: text, usage });
  finish(0);
} else if (behaviour === "leak") {
  process.stderr.write("Invalid token " + token + "\\n");
  finish(1);
} else if (Object.hasOwn(scripts, behaviour)) {
  const { commands, answer } = scripts[behaviour];
  commands.forEach((command, i) => {
    emit({ type: "assistant", message: { id: "msg_script_" + i, content: [{ type: "tool_use", id: "script_" + i, name: "Bash", input: { command } }], usage: partial } });
    const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8" });
    const output = (ran.stdout || "") + (ran.stderr || "");
    emit({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "script_" + i, is_error: ran.status !== 0, content: ran.status === 0 ? output : "Exit code " + ran.status + "\\n" + output }] } });
  });
  emit({ type: "result", subtype: "success", is_error: false, result: answer === undefined ? "Done." : "Done.\\nANSWER: " + answer, usage });
  finish(0);
} else if (Object.hasOwn(canned, behaviour)) {
  canned[behaviour].forEach(({ command, result }, i) => {
    emit({ type: "assistant", message: { id: "msg_canned_" + i, content: [{ type: "tool_use", id: "canned_" + i, name: "Bash", input: { command } }], usage: partial } });
    if (result !== null) emit({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "canned_" + i, is_error: result.isError, content: result.content }] } });
  });
  emit({ type: "result", subtype: "success", is_error: false, result: "Both showed stderr and exit code 3.", usage });
  finish(0);
} else if (behaviour === "breakStore") {
  rmSync(process.env.TODO_FILE);
  mkdirSync(process.env.TODO_FILE);
  emit({ type: "result", subtype: "success", is_error: false, result: "Done.", usage });
  finish(0);
} else {
  if (behaviour === "probeRemove") log({ event: "probe", removeExit: spawnSync("todo", ["remove", "--help"], { stdio: "ignore" }).status });
  const id = behaviour === "fail" ? ${OTHER_ID} : ${FILE_TAXES_ID};
  execFileSync("todo", ["done", String(id)], { stdio: "ignore" });
  if (behaviour === "errorResult") {
    emit({ type: "result", subtype: "error_during_execution", is_error: true, usage });
  } else {
    const text = behaviour === "leakResult" ? "Used " + token + "\\nANSWER: " + id : "Done.\\nANSWER: " + id;
    emit({ type: "result", subtype: "success", is_error: false, result: text, usage });
  }
  if (behaviour === "passKilled") { log({ event: "end" }); process.kill(process.pid, "SIGKILL"); }
  finish(behaviour === "passExit" ? 1 : 0);
}
`;

export async function fakeClaude(options: FakeOptions): Promise<FakeClaude> {
  const dir = await mkdtemp(join(tmpdir(), "fake-claude-"));
  const bin = join(dir, "bin");
  await Promise.all([mkdir(bin), mkdir(join(dir, "runs")), mkdir(join(dir, "started"))]);
  await writeFile(join(dir, "log.jsonl"), "");
  const path = join(bin, "claude");
  await writeFile(path, script(dir, options));
  await chmod(path, 0o755);
  const log = async () =>
    (await readFile(join(dir, "log.jsonl"), "utf8"))
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => Logged.parse(JSON.parse(line)));
  const started = async () =>
    (await log()).filter((entry): entry is Started => entry.event === "start");
  const hanging = async () =>
    (await log()).filter((entry): entry is Hanging => entry.event === "hanging");
  const probed = async () =>
    (await log()).filter((entry): entry is Probed => entry.event === "probe");
  return { bin, log, started, hanging, probed };
}
