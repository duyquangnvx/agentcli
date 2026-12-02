import { createCli } from "../../../src/index.ts";
import { globalSetup } from "../../../src/setup/index.ts";

const packageDir = process.env.FIXTURE_PACKAGE_DIR;
if (packageDir === undefined) throw new Error("Set FIXTURE_PACKAGE_DIR to the running package.");

await createCli({ name: "tool", packageFrom: packageDir, commands: { ...globalSetup() } }).main();
