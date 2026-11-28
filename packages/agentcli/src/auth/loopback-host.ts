import { spawn } from "node:child_process";
import { isatty } from "node:tty";

import { z } from "zod";

import { defineResource, type Resource } from "../index.ts";
import { ServerUrl } from "./server.ts";

const LISTENER_VARIABLE = "AGENTCLI_LOOPBACK_FLOW";

const LISTENER_START_MS = 20_000;

interface Listening {
  readonly authorizationUrl: string;
}

const ListeningMessage: z.ZodType<Listening> = z.object({ authorizationUrl: ServerUrl });

/**
 * The processes a Loopback Grant's `login` runs: `listeningFor` is the flow id when this process is the listener `launch` spawned, which tells `launch` it listens with `report`.
 * `openBrowser` hands a URL to the OS's browser.
 */
export interface LoopbackHost {
  readonly listeningFor: string | undefined;
  readonly interactive: boolean;
  launch(flowId: string): Promise<Listening>;
  report(listening: Listening): void;
  openBrowser(url: string): Promise<void>;
}

const launch = (flowId: string): Promise<Listening> =>
  new Promise((resolve, reject) => {
    const [entry, ...args] = process.argv.slice(1);
    if (entry === undefined) {
      reject(new Error("The CLI has no entry script to run again as the listener."));
      return;
    }
    const child = spawn(process.execPath, [...process.execArgv, entry, ...args], {
      detached: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      windowsHide: true,
      // oxlint-disable-next-line local/no-process-env -- The listener is this same process run again, so it gets this process's whole environment, not one call's declared env.
      env: { ...process.env, [LISTENER_VARIABLE]: flowId },
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`The listener did not start within ${LISTENER_START_MS} ms.`));
    }, LISTENER_START_MS);
    const settle = (): void => {
      clearTimeout(timer);
      child.removeAllListeners();
    };
    child.once("message", (message) => {
      settle();
      const parsed = ListeningMessage.safeParse(message);
      if (child.connected) child.disconnect();
      child.unref();
      if (parsed.success) resolve(parsed.data);
      else reject(new Error("The listener reported something other than its authorization URL."));
    });
    child.once("error", (error) => {
      settle();
      reject(error);
    });
    child.once("exit", (code, signal) => {
      settle();
      reject(new Error(`The listener exited with ${signal ?? code} before it listened.`));
    });
  });

const report = (listening: Listening): void => {
  if (process.send === undefined) return;
  process.send(listening, () => {
    if (process.connected) process.disconnect();
  });
};

const browserCommand = (url: string): readonly [string, readonly string[]] => {
  switch (process.platform) {
    case "win32":
      // rundll32 takes the URL as one argument; `cmd /c start` would split it at each `&`.
      return ["rundll32.exe", ["url.dll,FileProtocolHandler", url]];
    case "darwin":
      return ["open", [url]];
    default:
      return ["xdg-open", [url]];
  }
};

const openBrowser = (url: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const [file, args] = browserCommand(url);
    const child = spawn(file, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });

/** The processes of the machine the call runs on. Replace it in a test with `replace(loopbackHost, fake)`. */
export const loopbackHost: Resource<
  LoopbackHost,
  Readonly<Record<never, never>>,
  Readonly<Record<never, never>>
> = defineResource({
  create: (): LoopbackHost => ({
    // oxlint-disable-next-line local/no-process-env -- Only login sets this, on the process it spawns; a call's env cannot carry it, as an Operator never sets it.
    listeningFor: process.env[LISTENER_VARIABLE],
    interactive: isatty(0) && isatty(1),
    launch,
    report,
    openBrowser,
  }),
});
