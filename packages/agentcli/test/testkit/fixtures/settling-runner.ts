import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { call } from "../../../src/testkit/call.ts";

const DEADLINE_MS = 3_000;
const SIGTERM_AFTER_MS = 2_000;
const EXIT_AFTER_SIGTERM_MS = 100;
const KEEP_ALIVE_MS = 1_000;

const dir = process.argv[2];
if (dir === undefined) throw new Error("Expected a scratch folder as the first argument.");
const script = join(dir, "cli.mjs");
writeFileSync(
  script,
  `import { createConnection } from "node:net";
process.on("SIGTERM", () => {
  createConnection(process.env.AGENTCLI_READY_SOCKET).end("\\n");
  setTimeout(() => process.exit(143), ${EXIT_AFTER_SIGTERM_MS});
});
setInterval(() => {}, ${KEEP_ALIVE_MS});`,
);
const path = process.env.PATH;
const c = await call(
  { command: [process.execPath, script], env: path === undefined ? {} : { PATH: path }, cwd: dir },
  ["show"],
  { deadlineMs: DEADLINE_MS, sigtermAfterMs: SIGTERM_AFTER_MS },
);
process.stdout.write(`${c.kind}\n`);
