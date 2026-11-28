import { spawn } from "node:child_process";

import { z } from "zod";

import { defineResource, type Resource } from "../index.ts";
import { type CallSurroundings, SURROUNDINGS } from "../internal/surroundings.ts";
import { ServerUrl } from "./server.ts";

const LISTENER_VARIABLE = "AGENTCLI_LOOPBACK_FLOW";

const LISTENER_START_MS = 20_000;

interface Listening {
  readonly authorizationUrl: string;
}

const ListeningMessage: z.ZodType<Listening> = z.object({ authorizationUrl: ServerUrl });

/** The processes a Loopback Grant's `login` runs: `launch` runs the call again as the listener, which tells it where to sign in with `report`, and `openBrowser` hands a URL to the OS's browser. */
export interface LoopbackHost {
  launch(flowId: string): Promise<Listening>;
  report(listening: Listening): void;
  openBrowser(url: string): Promise<void>;
}

export interface LoopbackCall {
  readonly listeningFor: string | undefined;
  readonly interactive: boolean;
}

const NO_ENTRY =
  "The CLI is not running through main(), so there is no entry to run again as the listener; a host program that calls cli.run cannot sign in with a Loopback Grant.";

const launchOf =
  ({ argv, env, relaunch }: CallSurroundings) =>
  (flowId: string): Promise<Listening> =>
    new Promise((resolve, reject) => {
      if (relaunch === undefined) {
        reject(new Error(NO_ENTRY));
        return;
      }
      const child = spawn(relaunch.command, [...relaunch.args, ...argv], {
        detached: true,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        windowsHide: true,
        env: { ...env, [LISTENER_VARIABLE]: flowId },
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

export const hostOf = (surroundings: CallSurroundings): LoopbackHost => ({
  launch: launchOf(surroundings),
  report,
  openBrowser,
});

/** The processes of the machine the call runs on. Replace it in a test with `replace(loopbackHost, fake)`. */
export const loopbackHost: Resource<
  LoopbackHost,
  Readonly<Record<never, never>>,
  Readonly<Record<never, never>>
> = defineResource({ create: (ctx): LoopbackHost => hostOf(ctx[SURROUNDINGS]) });

/** Whether the call is the listener `launch` started, for which flow, and whether a person reads its output, so `login` opens the browser for them. */
export const loopbackCall: Resource<
  LoopbackCall,
  Readonly<Record<never, never>>,
  Readonly<Record<never, never>>
> = defineResource({
  create: (ctx): LoopbackCall => ({
    listeningFor: ctx[SURROUNDINGS].env[LISTENER_VARIABLE],
    interactive: ctx[SURROUNDINGS].isTTY,
  }),
});
