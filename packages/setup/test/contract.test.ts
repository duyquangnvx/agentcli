import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createCli } from "@duyquangnvx/agentcli";
import { expect, test } from "vitest";
import { globalSetup } from "../src/index.ts";

const CONTRACT = fileURLToPath(new URL("../../agentcli/docs/contract.md", import.meta.url));

test("the kernel's docs/contract.md names every Error Code setup and update declare", async () => {
  const contract = await readFile(CONTRACT, "utf8");
  const cli = createCli({ name: "acme", version: "1.0.0", commands: { ...globalSetup() } });

  const codes = cli.schema().commands.flatMap((command) => Object.keys(command.errors ?? {}));
  const missing = [...new Set(codes)].filter((code) => !contract.includes(`\`${code}\``));

  expect(codes).toContain("NOT_GLOBAL_INSTALL");
  expect(missing).toEqual([]);
});
