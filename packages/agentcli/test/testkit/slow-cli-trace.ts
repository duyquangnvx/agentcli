import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { z } from "zod";

export const slowCli = fileURLToPath(new URL("./fixtures/slow-cli.ts", import.meta.url));
export const CANCEL_GRACE_MS = 2_000;
export const SLOW_DISPOSE_MS = 1_300;

const Trace = z.object({
  mainAt: z.number(),
  readyAt: z.number(),
  sigtermAt: z.number(),
  exitAt: z.number(),
  exitCode: z.number(),
});
type Trace = z.infer<typeof Trace>;

export async function signalledRun(traceFile: string): Promise<Trace> {
  const signalled = (await readFile(traceFile, "utf8"))
    .trimEnd()
    .split("\n")
    .map((line): unknown => JSON.parse(line))
    .filter((line) => z.object({ sigtermAt: z.number() }).safeParse(line).success)
    .map((line) => Trace.parse(line));
  const [run] = z.tuple([Trace]).parse(signalled);
  return run;
}
