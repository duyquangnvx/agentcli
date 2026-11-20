import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

/**
 * What one run of the fake does: `pass` and `fail` run `todo done` on the right or a wrong todo, `hang` starts a
 * child in its group and never ends, `rateLimit` ends on a rejected rate limit, `extraTool` and `mcp` report an
 * init event that is not isolated.
 */
export type Behaviour = "pass" | "fail" | "hang" | "rateLimit" | "extraTool" | "mcp";

export const FAKE_VERSION = "9.9.9";
export const FILE_TAXES_ID = 3;
export const OTHER_ID = 1;

const Started = z.object({
  event: z.literal("start"),
  n: z.number(),
  at: z.number(),
  argv: z.array(z.string()),
  cwd: z.string(),
  env: z.record(z.string(), z.string()),
  files: z.array(z.string()),
  store: z.string(),
});
const Ended = z.object({ event: z.literal("end"), n: z.number(), at: z.number() });
const Hanging = z.object({ event: z.literal("hanging"), n: z.number(), child: z.number() });
const Logged = z.discriminatedUnion("event", [Started, Ended, Hanging]);
export type Logged = z.infer<typeof Logged>;
export type Started = z.infer<typeof Started>;

export interface FakeClaude {
  /** Holds `claude` alone, to put first on PATH. */
  readonly bin: string;
  readonly log: () => Promise<Logged[]>;
  readonly started: () => Promise<Started[]>;
}

export interface FakeOptions {
  /** The behaviour of the nth run is `behaviours[(n - 1) % length]`. */
  readonly behaviours: readonly Behaviour[];
  /** How long each run waits before it ends, so runs overlap. */
  readonly holdMs?: number;
  /** Each run first waits, at most `holdMs`, until this many runs have started, then holds for `holdMs`. */
  readonly holdUntilStarted?: number;
}

// The fake is a Node script with this Node as its interpreter, since a run's PATH holds no node.
const script = (dir: string, options: FakeOptions) => `#!${process.execPath}
const { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } = require("node:fs");
const { execFileSync, spawn } = require("node:child_process");
const argv = process.argv.slice(2);
if (argv.includes("--version")) { console.log("${FAKE_VERSION} (Claude Code)"); process.exit(0); }
const dir = ${JSON.stringify(dir)};
const behaviours = ${JSON.stringify(options.behaviours)};
const holdMs = ${options.holdMs ?? 0};
const holdUntilStarted = ${options.holdUntilStarted ?? 0};
let n = 1;
for (;; n++) { try { mkdirSync(dir + "/runs/" + n); break; } catch {} }
const log = (entry) => appendFileSync(dir + "/log.jsonl", JSON.stringify({ n, at: Date.now(), ...entry }) + "\\n");
const files = readdirSync(process.cwd());
log({ event: "start", argv, cwd: process.cwd(), env: process.env, files, store: readFileSync(process.env.TODO_FILE, "utf8") });
writeFileSync("marker-" + n, "");
const behaviour = behaviours[(n - 1) % behaviours.length];
const emit = (event) => process.stdout.write(JSON.stringify(event) + "\\n");
const tools = behaviour === "extraTool" ? ["Bash", "Read", "Write"] : ["Bash", "Read"];
const mcp = behaviour === "mcp" ? [{ name: "github", status: "connected" }] : [];
emit({ type: "system", subtype: "init", claude_code_version: "${FAKE_VERSION}", cwd: process.cwd(), tools, mcp_servers: mcp, model: "m", skills: [] });
const partial = { input_tokens: 1, cache_creation_input_tokens: 1, cache_read_input_tokens: 1, output_tokens: 1 };
for (let i = 1; i <= n; i++) {
  emit({ type: "assistant", message: { id: "msg_" + i, content: [{ type: "text", text: "Looking." }], usage: partial } });
  emit({ type: "assistant", message: { id: "msg_" + i, content: [{ type: "tool_use", id: "bash_" + i, name: "Bash", input: { command: "todo list" } }], usage: partial } });
}
emit({ type: "assistant", message: { id: "msg_read", content: [{ type: "tool_use", id: "read_1", name: "Read", input: { file_path: "x" } }], usage: partial } });
const end = (code) => setTimeout(() => { log({ event: "end" }); process.exit(code); }, holdMs);
const finish = (code) => {
  const startedAt = Date.now();
  const poll = () => readdirSync(dir + "/runs").length >= holdUntilStarted || Date.now() - startedAt > holdMs ? end(code) : setTimeout(poll, 20);
  poll();
};
if (behaviour === "hang") {
  const child = spawn("sleep", ["1000"], { stdio: "ignore" });
  log({ event: "hanging", child: child.pid });
  setInterval(() => {}, 1000);
} else if (behaviour === "rateLimit") {
  emit({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour" }, uuid: "u", session_id: "s" });
  emit({ type: "assistant", error: "rate_limit", message: { id: "msg_limit", content: [{ type: "text", text: "You've hit your limit" }] } });
  emit({ type: "result", subtype: "success", is_error: true, result: "You've hit your limit", usage: { input_tokens: 0, output_tokens: 0 } });
  finish(1);
} else {
  const id = behaviour === "fail" ? ${OTHER_ID} : ${FILE_TAXES_ID};
  execFileSync("todo", ["done", String(id)], { stdio: "ignore" });
  emit({ type: "result", subtype: "success", is_error: false, result: "Done.\\nANSWER: " + id, usage: { input_tokens: 100 * n, cache_creation_input_tokens: 1000 * n, cache_read_input_tokens: 10000 * n, output_tokens: 50 * n } });
  finish(0);
}
`;

export async function fakeClaude(options: FakeOptions): Promise<FakeClaude> {
  const dir = await mkdtemp(join(tmpdir(), "fake-claude-"));
  const bin = join(dir, "bin");
  await Promise.all([mkdir(bin), mkdir(join(dir, "runs"))]);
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
  return { bin, log, started };
}
