import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { z } from "zod";
import { createCli, defineCommand } from "../src/index.ts";

const CONTRACT = fileURLToPath(new URL("../docs/contract.md", import.meta.url));
const README = fileURLToPath(new URL("../README.md", import.meta.url));

const ping = defineCommand({ description: "Answer pong.", input: z.object({}), run: () => "pong" });
const cli = createCli({ name: "acme", version: "1.0.0", commands: { ping } });

test("docs/contract.md names every framework Error Code and global flag --schema publishes", async () => {
  const contract = await readFile(CONTRACT, "utf8");
  const { errors, globalFlags } = cli.schema();

  const missing = [...Object.keys(errors), ...Object.keys(globalFlags)].filter(
    (name) => !contract.includes(`\`${name}\``),
  );

  expect(missing).toEqual([]);
});

test("the README links docs/contract.md", async () => {
  expect(await readFile(README, "utf8")).toContain("](docs/contract.md)");
});
