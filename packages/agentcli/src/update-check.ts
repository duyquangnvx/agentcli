import { spawn } from "node:child_process";

import type { Clock } from "./clock.ts";
import { type Command, type CommandTree, isCommand } from "./command.ts";
import type { EnvSource } from "./config-dir.ts";
import { type CliError, frameworkError } from "./errors.ts";
import { messageOf } from "./internal/message.ts";
import { npxLatest } from "./internal/registry.ts";
import type { Relaunch } from "./internal/surroundings.ts";
import {
  type LatestKnown,
  UPDATE_CHECK,
  UPDATE_CHECK_VARIABLE,
  type UpdateCache,
  UpdateCheckFound,
  type UpdateCheckMarked,
} from "./internal/update-check.ts";
import type { Outcome } from "./outcome.ts";
import type { CliInfo } from "./package.ts";

const UPDATE_CHECK_DEADLINE_MS = 30_000;

/** The error to throw when the CLI's server names a minimum version above the running one; the CLI reads that from its own server's answer. */
export function cliTooOld(
  cli: Pick<CliInfo, "name" | "version" | "packageName" | "registry">,
  minimum: string,
): CliError {
  const { name, version, packageName, registry } = cli;
  const update = `\`${name} update\` where it was installed with setup`;
  const ways =
    packageName === null
      ? update
      : `${update}, or \`${npxLatest(packageName, registry)}\` with the same arguments`;
  return frameworkError(
    "CLI_TOO_OLD",
    `${name} ${version} is older than ${minimum}, the oldest version its server accepts.`,
    {
      hint: `Update ${name} to ${minimum} or later, then re-run: ${ways}.`,
      details: { minimum, current: version },
    },
  );
}

/** The `update` command that carries the Update Check, and where it is mounted. */
export interface UpdateCheckSite {
  readonly path: readonly string[];
  readonly check: Command;
}

const isMarked = (command: Command): command is Command & UpdateCheckMarked<Command> => {
  if (!(UPDATE_CHECK in command)) return false;
  const check: unknown = command[UPDATE_CHECK];
  return typeof check === "object" && check !== null && "kind" in check && check.kind === "command";
};

export function updateCheckIn(
  tree: CommandTree,
  path: readonly string[] = [],
): UpdateCheckSite | undefined {
  for (const [name, node] of Object.entries(tree)) {
    const at = [...path, name];
    if (!isCommand(node)) {
      const found = updateCheckIn(node, at);
      if (found) return found;
    } else if (isMarked(node)) {
      return { path: at, check: node[UPDATE_CHECK] };
    }
  }
  return undefined;
}

const UNKNOWN: LatestKnown = { latest: null, upToDate: null };

interface UpdateCheckPlace {
  readonly env: EnvSource;
  readonly cache: UpdateCache | undefined;
}

const isSet = (value: string | undefined): boolean => value !== undefined && value !== "";

function cacheOf(
  cli: CliInfo,
  site: UpdateCheckSite | undefined,
  { env, cache }: UpdateCheckPlace,
): UpdateCache | undefined {
  if (site === undefined || cli.packageDir === null) return undefined;
  if (isSet(env.CI) || isSet(env.NO_UPDATE_NOTIFIER)) return undefined;
  return cache;
}

export interface VersionAsk extends UpdateCheckPlace {
  readonly now: () => number;
  readonly relaunch: Relaunch | undefined;
}

/**
 * What `--version` gives of the latest version. When the cache is missing or stale and a check may start, it starts one
 * in the background and settles once it has started, or once the cache records why it could not.
 */
export async function latestForVersion(
  cli: CliInfo,
  site: UpdateCheckSite | undefined,
  ask: VersionAsk,
): Promise<LatestKnown> {
  const cache = cacheOf(cli, site, ask);
  if (cache === undefined) return UNKNOWN;
  const { known, due } = cache.read(cli.version, ask.now());
  if (ask.relaunch && due) await startInBackground(ask.relaunch, ask.env, cache, ask.now());
  return known;
}

function startInBackground(
  relaunch: Relaunch,
  env: EnvSource,
  cache: UpdateCache,
  now: number,
): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn(relaunch.command, [...relaunch.args, "--version"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: { ...env, [UPDATE_CHECK_VARIABLE]: "1" },
    });
    child.once("spawn", resolve);
    child.on("error", (error) => {
      const why = `Could not start the Update Check: ${error.message}`;
      cache
        .recordFailed(why, now)
        .catch((unwritten: unknown) => {
          process.emitWarning(`${why}; nor record that in ${cache.path}: ${messageOf(unwritten)}`);
        })
        .finally(resolve);
    });
    child.unref();
  });
}

/** Whether this call is the background Update Check `--version` started. */
export const isUpdateCheckCall = (argv: readonly string[], env: EnvSource): boolean =>
  isSet(env[UPDATE_CHECK_VARIABLE]) && argv.length === 1 && argv[0] === "--version";

function record(cache: UpdateCache, outcome: Outcome, late: boolean, now: number): Promise<void> {
  if (late) {
    return cache.recordFailed(`No answer within ${UPDATE_CHECK_DEADLINE_MS / 1000} s.`, now);
  }
  switch (outcome.kind) {
    case "done":
      return cache.recordFound(UpdateCheckFound.parse(outcome.data), now);
    case "failed":
      return cache.recordFailed(outcome.failure.message, now);
    case "cancelled":
      return cache.recordFailed(`Stopped by ${outcome.signal}.`, now);
    case "dryRun":
    case "help":
      throw new Error(`The Update Check ended as ${outcome.kind}, not with its result.`);
  }
}

export interface CheckRun extends UpdateCheckPlace {
  readonly signal: AbortSignal;
  readonly clock: Pick<Clock, "now">;
  readonly waitClock: Pick<Clock, "sleep">;
  readonly run: (signal: AbortSignal) => Promise<Outcome>;
}

/** Runs the Update Check in the foreground and records what it found, or why it found nothing, keeping the last latest it knew. */
export async function runUpdateCheck(
  cli: CliInfo,
  site: UpdateCheckSite,
  check: CheckRun,
): Promise<void> {
  const cache = cacheOf(cli, site, check);
  if (cache === undefined) return;
  const stop = new AbortController();
  let late = false;
  const timer = check.waitClock.sleep(UPDATE_CHECK_DEADLINE_MS, stop.signal).then(() => {
    if (stop.signal.aborted) return;
    late = true;
    stop.abort("SIGTERM");
  });
  try {
    const outcome = await check.run(AbortSignal.any([check.signal, stop.signal]));
    await record(cache, outcome, late, check.clock.now());
  } catch (error) {
    await cache.recordFailed(messageOf(error), check.clock.now());
    throw error;
  } finally {
    stop.abort();
    await timer;
  }
}
