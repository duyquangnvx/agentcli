import { expect, test } from "vitest";

import { CredentialStoreUnavailable } from "../../src/auth/credential-store.ts";
import {
  macosKeychain,
  type RunTool,
  runTool,
  secretService,
  type ToolOutcome,
} from "../../src/auth/os-credentials.ts";

const ITEM = { service: "agentcli:acme", account: "https_id.example.com/it's" };
const SECRET = "secret-refresh-1";

interface Ran {
  readonly file: string;
  readonly args: readonly string[];
  readonly stdin: string;
}

const fakeTool = (...outcomes: ToolOutcome[]) => {
  const ran: Ran[] = [];
  const run: RunTool = async (file, args, stdin) => {
    ran.push({ file, args, stdin });
    const outcome = outcomes.shift();
    if (outcome === undefined) throw new Error("the fake tool has no answer left");
    return outcome;
  };
  return { run, ran };
};

const ok = (stdout = ""): ToolOutcome => ({ code: 0, stdout, stderr: "" });

test("a tool that is not installed makes the credential store unavailable, naming it", async () => {
  const ran = runTool("agentcli-no-such-tool", [], "");
  await expect(ran).rejects.toBeInstanceOf(CredentialStoreUnavailable);
  await expect(ran).rejects.toThrow("agentcli-no-such-tool");
});

test("the macOS Keychain gets the secret on security -i's stdin, never in argv, and reads it back", async () => {
  const tool = fakeTool(ok(), ok(`${Buffer.from(SECRET).toString("base64")}\n`));
  const keychain = macosKeychain(tool.run);
  await keychain.write(ITEM, SECRET);
  expect(await keychain.read(ITEM)).toBe(SECRET);
  const [write, read] = tool.ran;
  expect(write?.args).toEqual(["-i"]);
  expect(write?.stdin).toContain(`-a 'https_id.example.com/it'"'"'s'`);
  expect(JSON.stringify(tool.ran.map((each) => each.args))).not.toContain(SECRET);
  expect(read?.args).toEqual([
    "find-generic-password",
    "-s",
    ITEM.service,
    "-a",
    ITEM.account,
    "-w",
  ]);
});

test("the macOS Keychain answers exit 44 as no item, and any other failure as unavailable with what security said", async () => {
  const notFound: ToolOutcome = {
    code: 44,
    stdout: "",
    stderr: "The specified item could not be found in the keychain.",
  };
  const locked: ToolOutcome = { code: 36, stdout: "", stderr: "User interaction is not allowed." };
  const keychain = macosKeychain(fakeTool(notFound, notFound, locked).run);
  expect(await keychain.read(ITEM)).toBeNull();
  expect(await keychain.remove(ITEM)).toBe(false);
  await expect(keychain.read(ITEM)).rejects.toThrow("User interaction is not allowed.");
});

test("the Secret Service gets the secret on secret-tool's stdin with no newline, and reads it back", async () => {
  const tool = fakeTool(ok(), ok(SECRET));
  const service = secretService(tool.run);
  await service.write(ITEM, SECRET);
  expect(await service.read(ITEM)).toBe(SECRET);
  const [store] = tool.ran;
  expect(store?.stdin).toBe(SECRET);
  expect(store?.args).toEqual([
    "store",
    `--label=${ITEM.service} ${ITEM.account}`,
    "service",
    ITEM.service,
    "account",
    ITEM.account,
  ]);
});

test("the Secret Service answers exit 1 with nothing on stderr as no item, and exit 1 with a message as unavailable", async () => {
  const nothing: ToolOutcome = { code: 1, stdout: "", stderr: "" };
  const noBus: ToolOutcome = {
    code: 1,
    stdout: "",
    stderr: "secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY\n",
  };
  const service = secretService(fakeTool(nothing, nothing, noBus).run);
  expect(await service.read(ITEM)).toBeNull();
  expect(await service.remove(ITEM)).toBe(false);
  const failed = service.read(ITEM);
  await expect(failed).rejects.toBeInstanceOf(CredentialStoreUnavailable);
  await expect(failed).rejects.toThrow("Cannot autolaunch D-Bus");
});
