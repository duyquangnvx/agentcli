import { createCli } from "@duyquangnvx/agentcli";
import { globalSetup } from "../../src/index.ts";

const packageDir = process.env.FIXTURE_PACKAGE_DIR;
if (packageDir === undefined) throw new Error("Set FIXTURE_PACKAGE_DIR to the running package.");

await createCli({ name: "tool", packageDir, commands: { ...globalSetup() } }).main();
