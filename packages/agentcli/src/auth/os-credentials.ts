import { spawn } from "node:child_process";
import { join } from "node:path";

import { defineResource, type Resource } from "../index.ts";
import {
  type CredentialItem,
  type CredentialStore,
  CredentialStoreUnavailable,
} from "./credential-store.ts";

const CREDENTIAL_TOOL_TIMEOUT_MS = 10_000;

/** How a tool the store spawned ended, with what it printed. */
export interface ToolOutcome {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs `file` with `args`, writing `stdin` to it; rejects with `CredentialStoreUnavailable` when it cannot start or does not end in time. */
export type RunTool = (
  file: string,
  args: readonly string[],
  stdin: string,
) => Promise<ToolOutcome>;

export const runTool: RunTool = (file, args, stdin) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      timeout: CREDENTIAL_TOOL_TIMEOUT_MS,
    });
    let stdout = "";
    let stderr = "";
    let stdinError: Error | undefined;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.stdin.on("error", (error) => {
      stdinError = error;
    });
    child.on("error", (error) => {
      reject(
        new CredentialStoreUnavailable(`${file} could not be run: ${error.message}`, {
          cause: error,
        }),
      );
    });
    child.on("close", (code, signal) => {
      if (signal !== null) {
        reject(
          new CredentialStoreUnavailable(
            `${file} did not answer within ${CREDENTIAL_TOOL_TIMEOUT_MS} ms`,
          ),
        );
        return;
      }
      const lost = stdinError === undefined || code === 0 ? "" : ` (${stdinError.message})`;
      resolve({ code, stdout, stderr: `${stderr}${lost}` });
    });
    child.stdin.end(stdin, "utf8");
  });

const failed = (tool: string, { code, stderr }: ToolOutcome): CredentialStoreUnavailable => {
  const said = stderr.trim();
  return new CredentialStoreUnavailable(
    said === "" ? `${tool} exited ${code}` : `${tool} exited ${code}: ${said}`,
  );
};

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const fromBase64 = (tool: string, text: string): string => {
  const trimmed = text.trim();
  if (!BASE64.test(trimmed)) {
    throw new CredentialStoreUnavailable(`${tool} printed something other than the stored secret`);
  }
  return Buffer.from(trimmed, "base64").toString("utf8");
};

const toBase64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");

const SECURITY = "/usr/bin/security";
const SECURITY_EXIT_ERR_SEC_ITEM_NOT_FOUND = 44;
const SECURITY_INTERACTIVE_MAX_LINE = 4095;

const shellQuoted = (value: string): string => `'${value.replaceAll("'", `'"'"'`)}'`;

/**
 * The macOS Keychain through `/usr/bin/security`: an item it creates trusts `security`, so reading it back shows no dialog.
 * The secret is written through `security -i`'s stdin, never argv, and kept as base64, since `-w` prints a secret that is not printable as hex.
 */
export const macosKeychain = (run: RunTool = runTool): CredentialStore => {
  const item = ({ service, account }: CredentialItem): string[] => ["-s", service, "-a", account];
  return {
    name: "the macOS Keychain",
    read: async (at) => {
      const outcome = await run(SECURITY, ["find-generic-password", ...item(at), "-w"], "");
      if (outcome.code === SECURITY_EXIT_ERR_SEC_ITEM_NOT_FOUND) return null;
      if (outcome.code !== 0) throw failed("security", outcome);
      return fromBase64("security", outcome.stdout);
    },
    write: async ({ service, account }, secret) => {
      const line = `add-generic-password -U -s ${shellQuoted(service)} -a ${shellQuoted(account)} -w ${toBase64(secret)}\n`;
      if (Buffer.byteLength(line, "utf8") > SECURITY_INTERACTIVE_MAX_LINE) {
        throw new CredentialStoreUnavailable(
          `the secret is too long for security -i, whose lines hold at most ${SECURITY_INTERACTIVE_MAX_LINE} bytes`,
        );
      }
      const outcome = await run(SECURITY, ["-i"], line);
      if (outcome.code !== 0 || outcome.stderr.trim() !== "") throw failed("security", outcome);
    },
    remove: async (at) => {
      const outcome = await run(SECURITY, ["delete-generic-password", ...item(at)], "");
      if (outcome.code === SECURITY_EXIT_ERR_SEC_ITEM_NOT_FOUND) return false;
      if (outcome.code !== 0) throw failed("security", outcome);
      return true;
    },
  };
};

const SECRET_TOOL = "secret-tool";

// secret-tool exits 1 both when nothing matched and on an error; only an error prints to stderr.
const nothingMatched = ({ code, stderr }: ToolOutcome): boolean =>
  code === 1 && stderr.trim() === "";

/** The Secret Service (GNOME Keyring, KWallet, KeePassXC) through libsecret's `secret-tool`, the secret on stdin with no newline, which `store` would keep. */
export const secretService = (run: RunTool = runTool): CredentialStore => {
  const attributes = ({ service, account }: CredentialItem): string[] => [
    "service",
    service,
    "account",
    account,
  ];
  return {
    name: "the Secret Service",
    read: async (at) => {
      const outcome = await run(SECRET_TOOL, ["lookup", ...attributes(at)], "");
      if (nothingMatched(outcome)) return null;
      if (outcome.code !== 0) throw failed(SECRET_TOOL, outcome);
      return outcome.stdout;
    },
    write: async (at, secret) => {
      const label = `--label=${at.service} ${at.account}`;
      const outcome = await run(SECRET_TOOL, ["store", label, ...attributes(at)], secret);
      if (outcome.code !== 0) throw failed(SECRET_TOOL, outcome);
    },
    remove: async (at) => {
      const outcome = await run(SECRET_TOOL, ["clear", ...attributes(at)], "");
      if (nothingMatched(outcome)) return false;
      if (outcome.code !== 0) throw failed(SECRET_TOOL, outcome);
      return true;
    },
  };
};

const CRED_MAX_CREDENTIAL_BLOB_SIZE = 2560;
const SCRIPT_EXIT_NOT_FOUND = 44;

// PowerShell 5.1 reads and prints in the OEM code page and writes progress and errors to stderr as CLIXML unless told otherwise; every value on stdin and stdout is base64, so no code page can change it.
const WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
trap { [Console]::Error.WriteLine($_.Exception.Message); exit 2 }
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AgentcliCredentials {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct CREDENTIAL {
    public uint Flags; public uint Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize; public IntPtr CredentialBlob; public uint Persist;
    public uint AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredReadW(string target, uint type, uint flags, out IntPtr credential);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredWriteW(ref CREDENTIAL credential, uint flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredDeleteW(string target, uint type, uint flags);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr buffer);
  const uint GENERIC = 1, PERSIST_LOCAL_MACHINE = 2;
  const int NOT_FOUND = 1168;
  public static byte[] Read(string target) {
    IntPtr found;
    if (!CredReadW(target, GENERIC, 0, out found)) {
      int error = Marshal.GetLastWin32Error();
      if (error == NOT_FOUND) return null;
      throw new System.ComponentModel.Win32Exception(error);
    }
    try {
      CREDENTIAL credential = (CREDENTIAL)Marshal.PtrToStructure(found, typeof(CREDENTIAL));
      byte[] blob = new byte[credential.CredentialBlobSize];
      Marshal.Copy(credential.CredentialBlob, blob, 0, blob.Length);
      return blob;
    } finally { CredFree(found); }
  }
  public static void Write(string target, string user, byte[] blob) {
    CREDENTIAL credential = new CREDENTIAL();
    credential.Type = GENERIC; credential.TargetName = target; credential.UserName = user;
    credential.Persist = PERSIST_LOCAL_MACHINE; credential.CredentialBlobSize = (uint)blob.Length;
    credential.CredentialBlob = Marshal.AllocHGlobal(blob.Length);
    try {
      Marshal.Copy(blob, 0, credential.CredentialBlob, blob.Length);
      if (!CredWriteW(ref credential, 0)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    } finally { Marshal.FreeHGlobal(credential.CredentialBlob); }
  }
  public static bool Delete(string target) {
    if (CredDeleteW(target, GENERIC, 0)) return true;
    int error = Marshal.GetLastWin32Error();
    if (error == NOT_FOUND) return false;
    throw new System.ComponentModel.Win32Exception(error);
  }
}
'@
function Decoded([string] $line) { [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line)) }
$op = [Console]::In.ReadLine()
$target = Decoded ([Console]::In.ReadLine())
switch ($op) {
  'read' {
    $blob = [AgentcliCredentials]::Read($target)
    if ($null -eq $blob) { exit ${SCRIPT_EXIT_NOT_FOUND} }
    [Console]::Out.Write([Convert]::ToBase64String($blob))
  }
  'write' {
    $user = Decoded ([Console]::In.ReadLine())
    [AgentcliCredentials]::Write($target, $user, [Convert]::FromBase64String([Console]::In.ReadLine()))
  }
  'remove' { if (-not [AgentcliCredentials]::Delete($target)) { exit ${SCRIPT_EXIT_NOT_FOUND} } }
  default { throw "unknown operation $op" }
}
`;

const ENCODED_SCRIPT = Buffer.from(WINDOWS_SCRIPT, "utf16le").toString("base64");

// By absolute path, so PATH cannot put another powershell.exe first; -EncodedCommand is not subject to the ExecutionPolicy, as -File is.
const powershellIn = (systemRoot: string): string =>
  join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

const DEFAULT_SYSTEM_ROOT = "C:\\Windows";

/** Windows Credential Manager through the PowerShell 5.1 in `systemRoot`, which ships with Windows, calling `CredReadW`, `CredWriteW` and `CredDeleteW`; the secret is kept as its UTF-8 bytes. */
export const windowsCredentialManager = (
  systemRoot: string = DEFAULT_SYSTEM_ROOT,
  run: RunTool = runTool,
): CredentialStore => {
  const call = (lines: readonly string[]): Promise<ToolOutcome> =>
    run(
      powershellIn(systemRoot),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", ENCODED_SCRIPT],
      `${lines.join("\n")}\n`,
    );
  const targetOf = ({ service, account }: CredentialItem): string =>
    toBase64(`${service}:${account}`);
  return {
    name: "Windows Credential Manager",
    read: async (at) => {
      const outcome = await call(["read", targetOf(at)]);
      if (outcome.code === SCRIPT_EXIT_NOT_FOUND) return null;
      if (outcome.code !== 0) throw failed("PowerShell", outcome);
      return fromBase64("PowerShell", outcome.stdout);
    },
    write: async (at, secret) => {
      const bytes = Buffer.byteLength(secret, "utf8");
      if (bytes > CRED_MAX_CREDENTIAL_BLOB_SIZE) {
        throw new CredentialStoreUnavailable(
          `the secret is ${bytes} bytes, and Windows Credential Manager holds at most ${CRED_MAX_CREDENTIAL_BLOB_SIZE}`,
        );
      }
      const outcome = await call(["write", targetOf(at), toBase64(at.account), toBase64(secret)]);
      if (outcome.code !== 0) throw failed("PowerShell", outcome);
    },
    remove: async (at) => {
      const outcome = await call(["remove", targetOf(at)]);
      if (outcome.code === SCRIPT_EXIT_NOT_FOUND) return false;
      if (outcome.code !== 0) throw failed("PowerShell", outcome);
      return true;
    },
  };
};

const unsupported = (platform: string): CredentialStore => {
  const refuse = async (): Promise<never> => {
    throw new CredentialStoreUnavailable(`agentcli has no credential store for ${platform}`);
  };
  return { name: `a credential store on ${platform}`, read: refuse, write: refuse, remove: refuse };
};

const osCredentialStore = (platform: NodeJS.Platform, systemRoot: string): CredentialStore => {
  switch (platform) {
    case "darwin":
      return macosKeychain();
    case "linux":
      return secretService();
    case "win32":
      return windowsCredentialManager(systemRoot);
    default:
      return unsupported(platform);
  }
};

const systemRootOfThisMachine = (): string =>
  // oxlint-disable-next-line local/no-process-env -- Windows' own folder belongs to the machine, not to a call's env, which could not even declare it, as its name is not UPPER_SNAKE_CASE.
  process.env.SystemRoot ?? DEFAULT_SYSTEM_ROOT;

/** The OS credential store of the machine the call runs on: the macOS Keychain, the Secret Service on Linux, Windows Credential Manager. Replace it in a test with `replace(credentialStore, fake)`. */
export const credentialStore: Resource<
  CredentialStore,
  Readonly<Record<never, never>>,
  Readonly<Record<never, never>>
> = defineResource({
  create: (): CredentialStore => osCredentialStore(process.platform, systemRootOfThisMachine()),
});
