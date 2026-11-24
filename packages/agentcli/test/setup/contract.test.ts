import { expect, test } from "vitest";

import { createCli } from "../../src/index.ts";
import { globalSetup } from "../../src/setup/index.ts";
import { codesOf, contractCodes } from "../contract-codes.ts";

test.each(["setup", "update"])(
  "the kernel's contract gives %s exactly the codes and Exit Classes it declares",
  async (name) => {
    const cli = createCli({ name: "acme", version: "1.0.0", commands: { ...globalSetup() } });
    const command = cli.schema().commands.find((each) => each.command === name);

    expect((await contractCodes()).get(name)).toEqual(codesOf(command?.errors));
  },
);
