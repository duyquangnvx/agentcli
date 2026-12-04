import { spawn } from "node:child_process";

import { z } from "zod";

import { ServerUrl } from "./server-url.ts";
import { type CallSurroundings, SURROUNDINGS } from "./surroundings.ts";

export const LISTENER_VARIABLE = "AGENTCLI_LOOPBACK_FLOW";

const LISTENER_START_MS = 20_000;

/** What the listener reports: where to sign in, or the error that kept it from building that URL, such as an issuer whose metadata could not be read. */
export type Listening =
  | { readonly kind: "listening"; readonly authorizationUrl: string }
  | {
      readonly kind: "failed";
      readonly code: string;
      readonly message: string;
      readonly hint?: string | undefined;
      readonly details?: Readonly<Record<string, string | number | boolean>> | undefined;
    };

const ListeningMessage: z.ZodType<Listening> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("listening"), authorizationUrl: ServerUrl }),
  z.object({
    kind: z.literal("failed"),
    code: z.string(),
    message: z.string(),
    hint: z.string().optional(),
    details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  }),
]);

/** The processes a Loopback Grant's `login` runs: `launch` runs the call again as the listener, which tells it where to sign in, or why it cannot, with `report`, and `openBrowser` hands a URL to the OS's browser. */
export interface LoopbackHost {
  launch(flowId: string): Promise<Listening>;
  report(listening: Listening): void;
  openBrowser(url: string): Promise<void>;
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
        else
          reject(
            new Error(
              "The listener reported something other than its authorization URL or its failure.",
            ),
          );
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

interface HostContext {
  readonly [SURROUNDINGS]: CallSurroundings;
}

/** The kernel's `Resource` shape for the host, as `src/internal` imports nothing of the kernel's (ADR 0018). */
export interface LoopbackHostResource {
  readonly kind: "resource";
  create(ctx: HostContext): LoopbackHost;
}

export const LOOPBACK_HOST: LoopbackHostResource = {
  kind: "resource",
  create: (ctx) => hostOf(ctx[SURROUNDINGS]),
};

/** What `cli.run`'s `resources` takes to replace the host with `fake`. */
export const replacingHost = (
  fake: LoopbackHost,
): { readonly resource: LoopbackHostResource; readonly value: LoopbackHost } => ({
  resource: LOOPBACK_HOST,
  value: fake,
});
