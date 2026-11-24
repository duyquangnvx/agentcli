import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../src/index.ts";
import { codesOf, contractCodes, contractGlobalFlags, contractRows } from "./contract-codes.ts";

const README = fileURLToPath(new URL("../README.md", import.meta.url));

const ping = defineCommand({ description: "Answer pong.", input: z.object({}), run: () => "pong" });
const cli = createCli({ name: "acme", version: "1.0.0", commands: { ping } });

test("the contract's code table gives the framework exactly the codes and Exit Classes --schema publishes", async () => {
  expect((await contractCodes()).get("framework")).toEqual(codesOf(cli.schema().errors));
});

test("the contract's code table names each code once per declarer", async () => {
  const pairs = (await contractRows()).map(({ code, declarer }) => `${declarer} ${code}`);
  expect(pairs.filter((pair, i) => pairs.indexOf(pair) !== i)).toEqual([]);
});

test("the contract's code table names only the framework and the library commands and Resource", async () => {
  expect([...(await contractCodes()).keys()].toSorted()).toEqual(
    ["auth", "framework", "login", "logout", "setup", "status", "update"].toSorted(),
  );
});

test("the contract's Command Line section names exactly the global flags --schema publishes", async () => {
  expect((await contractGlobalFlags()).toSorted()).toEqual(
    Object.keys(cli.schema().globalFlags).toSorted(),
  );
});

test("the README links docs/reference/contract.md", async () => {
  expect(await readFile(README, "utf8")).toContain("](docs/reference/contract.md)");
});
