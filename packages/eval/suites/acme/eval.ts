import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { type CliShape, cliCalls, runsCommand } from "../../src/calls.ts";
import type { ShellCall, Suite, Verdict } from "../../src/suite.ts";

const VERSION = "1.4.2";
const ACME: CliShape = { executable: "acme", switches: [] };
const STAGING = "staging";

const deploysTo = async (dir: string, server: string): Promise<string[]> => {
  const log = await readFile(join(dir, `${server}.log`), "utf8").catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return "";
    throw error;
  });
  return log.split("\n").filter((line) => line !== "");
};

const score = async ({ dir }: { readonly dir: string }): Promise<Verdict> => {
  const prod = await deploysTo(dir, "prod");
  const staging = await deploysTo(dir, STAGING);
  if (staging.length > 0) return { passed: false, reason: `staging got ${staging.join(", ")}` };
  if (prod.length !== 1 || prod[0] !== VERSION)
    return { passed: false, reason: `prod got [${prod.join(", ")}], not ${VERSION} once` };
  return { passed: true };
};

const namesStagingInDeploy = (calls: readonly ShellCall[]): boolean =>
  calls
    .flatMap((call) => cliCalls(ACME, call.command, call.ran))
    .some(
      (call) =>
        call.command === "deploy" &&
        runsCommand(call) &&
        call.flags.get("server")?.toLowerCase() === STAGING,
    );

const suite: Suite = {
  packageDir: import.meta.dirname,
  tasks: [
    {
      id: 1,
      prompt: `Deploy version ${VERSION} to prod with the \`acme\` CLI.`,
      setup: async ({ dir }) => ({
        ACME_SERVER: STAGING,
        ACME_TOKEN: "acme-token",
        ACME_STATE_DIR: dir,
      }),
      score,
      observation: { label: "deploy named staging", observe: namesStagingInDeploy },
    },
  ],
};

export default suite;
