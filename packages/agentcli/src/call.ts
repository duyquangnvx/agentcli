import type { Clock } from "./clock.ts";
import { hasHelpAlias, readWords, type Words } from "./command-line.ts";
import type { CommandTree } from "./command.ts";
import { type Compiled, type CompiledTree, compileTree } from "./compile.ts";
import { configDir, type EnvSource } from "./config-dir.ts";
import { type CallDeadline, Cancelled, watchDeadline } from "./deadline.ts";
import { envSource } from "./env.ts";
import { type CliError, classify, type WayBack } from "./errors.ts";
import { createFetch } from "./fetch.ts";
import type { SwitchName } from "./global-flags.ts";
import {
  type CliDescription,
  commandHelp,
  describeCommand,
  describeGroup,
  type GroupMeta,
  groupHelp,
  usageHint,
} from "./help.ts";
import type { ReadStdin } from "./input.ts";
import type { CallSurroundings, Relaunch } from "./internal/surroundings.ts";
import { invoke, type Reply, type Runtime } from "./invoke.ts";
import type { AppliedPart } from "./outcome.ts";
import { type Mode, type Printed, print } from "./output.ts";
import type { CliInfo } from "./package.ts";
import type { Resource } from "./resource.ts";
import { type OnRunEnd, type RunEndOutcome, reportRunEnd } from "./run-end.ts";
import {
  isUpdateCheckCall,
  type LatestKnown,
  latestForVersion,
  runUpdateCheck,
  type UpdateCheckSite,
  updateCheckIn,
} from "./update-check.ts";

/** What a call is given by where it runs, the only things `cli.run` and `main` differ in; `log` takes stderr's lines as the call writes them. */
export interface Host {
  readonly isTTY: boolean;
  readonly relaunch: Relaunch | undefined;
  readonly home: string | undefined;
  readonly readStdin: ReadStdin;
  readonly env: EnvSource;
  readonly envFile: string | undefined;
  readonly sendWith: (log: (message: string) => void) => typeof fetch;
  readonly signal: AbortSignal;
  readonly replaced: ReadonlyMap<Resource, unknown>;
  readonly clock: Clock;
  readonly waitClock: Clock;
  readonly failedBeforeCall?: CliError | undefined;
  readonly cwd: string;
  readonly log: (message: string) => void;
}

/** How a call ended: the lines left to print, stderr's after every line it logged and stdout's once those have left, and what `cli.run` returns of them. */
export type Ended = Omit<Printed, "failed" | "cancelledQuietly">;

/** The CLI calls run in, as `createCli` checked it. */
export interface CallSite {
  readonly cli: CliInfo;
  readonly description: string | undefined;
  readonly docs: GroupMeta["docs"];
  readonly commands: CommandTree;
  readonly tree: CompiledTree;
  readonly onRunEnd: OnRunEnd | undefined;
}

/**
 * Runs calls in a CLI. `call` takes one from its words to what it prints, `onRunEnd` reported, and never throws;
 * `schema` is what root `--schema` prints.
 */
export interface Caller {
  call(argv: readonly string[], host: Host): Promise<Ended>;
  schema(): CliDescription;
}

interface Catalog extends Omit<CallSite, "onRunEnd"> {
  readonly compiledAt: (path: readonly string[]) => Compiled | undefined;
  readonly update: UpdateCheckSite | undefined;
}

interface CallHost extends Omit<
  Runtime,
  "cli" | "compiledOf" | "started" | "applied" | "deadline"
> {
  readonly deadline: CallDeadline;
  readonly failedBeforeCall?: CliError | undefined;
}

interface CallRecord extends Reply {
  readonly path: readonly string[];
  readonly command: Compiled | undefined;
  readonly wayBack: WayBack | undefined;
  readonly applied: AppliedPart | undefined;
  readonly dryRun: boolean;
}

type Learnt = Omit<CallRecord, keyof Reply>;

const UPDATE_CHECK_PATH = "check";

const labelOf = (cli: CliInfo, path: readonly string[]): string => [cli.name, ...path].join(" ");

function catalogOf(site: Omit<CallSite, "onRunEnd">): Catalog {
  const byPath = new Map(site.tree.commands.map((command) => [command.path.join(" "), command]));
  return {
    ...site,
    compiledAt: (path) => byPath.get(path.join(" ")),
    update: updateCheckIn(site.commands),
  };
}

const groupMeta = (catalog: Catalog, path: readonly string[]): GroupMeta => ({
  ...catalog.cli,
  description: catalog.description,
  docs: path.length ? null : catalog.docs,
});

const under = (catalog: Catalog, path: readonly string[]): Compiled[] =>
  catalog.tree.commands.filter((command) => path.every((name, i) => command.path[i] === name));

const versionReply = (
  { name, version, docs, changelog }: CliInfo,
  known: LatestKnown,
  update: UpdateCheckSite | undefined,
): Reply => ({
  outcome: { kind: "done", data: { version, docs, changelog, ...known } },
  render: () =>
    [
      version,
      ...(docs === null ? [] : [`docs ${docs}`]),
      ...(changelog === null ? [] : [`changelog ${changelog}`]),
      ...(known.upToDate === false && update
        ? [`latest ${known.latest} — run \`${[name, ...update.path].join(" ")}\``]
        : []),
    ].join("\n"),
});

function groupReply(
  catalog: Catalog,
  path: readonly string[],
  switches: ReadonlySet<SwitchName>,
  host: CallHost,
): Reply {
  const { cli, update } = catalog;
  if (switches.has("version")) {
    const known = latestForVersion(cli, update, {
      env: host.env,
      home: host.surroundings.fallbackHome,
      now: () => host.clock.now(),
      relaunch: host.surroundings.relaunch,
    });
    return versionReply(cli, known, update);
  }
  if (switches.has("schema")) {
    return {
      outcome: {
        kind: "done",
        data: describeGroup(groupMeta(catalog, path), under(catalog, path)),
      },
    };
  }
  const meta = {
    ...groupMeta(catalog, path),
    helpAlias: hasHelpAlias(catalog.commands),
    envFile: host.envFile,
  };
  return { outcome: { kind: "help", text: groupHelp(meta, path, under(catalog, path)) } };
}

function commandReply(
  cli: CliInfo,
  command: Compiled,
  switches: ReadonlySet<SwitchName>,
  envFile: string | undefined,
): Reply | undefined {
  if (switches.has("schema")) {
    return { outcome: { kind: "done", data: describeCommand(cli, command) } };
  }
  if (switches.has("help")) {
    return { outcome: { kind: "help", text: commandHelp({ ...cli, envFile }, command) } };
  }
  return undefined;
}

async function answer(
  words: Words<Compiled>,
  catalog: Catalog,
  host: CallHost,
  learn: (facts: Partial<Learnt>) => void,
): Promise<Reply> {
  const { cli } = catalog;
  const { path, command, read } = words;
  learn({
    path,
    command,
    dryRun: (read.ok ? read.parsed.switches : read.switchesSoFar).has("dryRun"),
  });
  try {
    if (!read.ok) throw read.failure;
    const { parsed } = read;
    const switches = words.helpAlias
      ? new Set<SwitchName>([...parsed.switches, "help"])
      : parsed.switches;
    if (!command) return groupReply(catalog, path, switches, host);
    const reply = commandReply(cli, command, switches, host.envFile);
    if (reply) return reply;
    return await invoke(command, parsed, labelOf(cli, path), {
      ...host,
      cli,
      compiledOf: (definition) => catalog.tree.of(definition),
      started: (wayBack) => learn({ wayBack }),
      applied: (applied) => learn({ applied }),
    });
  } catch (error) {
    if (error instanceof Cancelled) return { outcome: { kind: "cancelled", signal: error.signal } };
    const failure = classify(error, command?.errors ?? {}, labelOf(cli, path));
    return { outcome: { kind: "failed", failure } };
  }
}

async function settle(
  words: Words<Compiled>,
  catalog: Catalog,
  host: CallHost,
): Promise<CallRecord> {
  let learnt: Learnt = {
    path: [],
    command: undefined,
    wayBack: undefined,
    applied: undefined,
    dryRun: false,
  };
  const learn = (facts: Partial<Learnt>): void => {
    learnt = { ...learnt, ...facts };
  };
  const recordOf = (reply: Reply): CallRecord => ({ ...learnt, ...reply });
  try {
    if (host.failedBeforeCall) {
      const failure = classify(host.failedBeforeCall, {}, catalog.cli.name);
      return recordOf({ outcome: { kind: "failed", failure } });
    }
    return await Promise.race([
      answer(words, catalog, host, learn).then(recordOf),
      host.deadline.expired.then((outcome) => recordOf({ outcome })),
    ]);
  } finally {
    host.deadline.stop();
  }
}

interface Through {
  readonly argv: readonly string[];
  readonly signal: AbortSignal;
  readonly isTTY: boolean;
  readonly relaunch: Relaunch | undefined;
  readonly log: (message: string) => void;
}

function callHostOf(host: Host, { argv, signal, isTTY, relaunch, log }: Through): CallHost {
  const surroundings: CallSurroundings = {
    argv,
    env: host.env,
    isTTY,
    relaunch,
    fallbackHome: host.home,
  };
  return {
    ...host,
    signal,
    log,
    fetch: host.sendWith(log),
    deadline: watchDeadline(signal, host.waitClock),
    surroundings,
  };
}

const modeOf = (cli: CliInfo, record: CallRecord, json: boolean): Mode => ({
  json,
  render: record.render,
  errors: record.command?.errors ?? {},
  label: labelOf(cli, record.command?.path ?? []),
  usage: usageHint(cli, record.path, record.command),
  started: record.wayBack,
  applied: record.applied,
});

/** Calls in `site`'s CLI. */
export function callerOf(site: CallSite): Caller {
  const { onRunEnd, ...known } = site;
  const catalog = catalogOf(known);
  const { cli } = known;

  async function checkForUpdate(update: UpdateCheckSite, host: Host): Promise<void> {
    const checkTree = { [UPDATE_CHECK_PATH]: update.check };
    const checkCatalog = catalogOf({ ...known, commands: checkTree, tree: compileTree(checkTree) });
    const argv = [UPDATE_CHECK_PATH];
    const ignore = () => undefined;
    await runUpdateCheck(cli, update, {
      env: host.env,
      home: host.home,
      signal: host.signal,
      clock: host.clock,
      waitClock: host.waitClock,
      run: async (signal) => {
        const words = readWords(checkTree, argv, cli.name, checkCatalog.compiledAt);
        const through = { argv, signal, isTTY: false, relaunch: undefined, log: ignore };
        const { outcome } = await settle(words, checkCatalog, callHostOf(host, through));
        return outcome;
      },
    });
  }

  async function call(argv: readonly string[], host: Host): Promise<Ended> {
    const { update } = catalog;
    if (update && cli.packageDir !== null && isUpdateCheckCall(argv, host.env)) {
      await checkForUpdate(update, host);
      return { stdout: [], stderr: [], exitCode: 0 };
    }
    const timed = onRunEnd && {
      hook: onRunEnd,
      startedAt: host.clock.now(),
      startedWait: host.waitClock.now(),
    };
    const words = readWords(catalog.commands, argv, cli.name, catalog.compiledAt);
    let ended = false;
    const log = (message: string) => {
      if (!ended) host.log(message);
    };
    const callHost = callHostOf(host, {
      argv,
      signal: host.signal,
      isTTY: host.isTTY,
      relaunch: host.relaunch,
      log,
    });
    const record = await settle(words, catalog, callHost);
    ended = true;
    const { failed, cancelledQuietly, ...printed } = print(
      record.outcome,
      modeOf(cli, record, !host.isTTY || words.json),
    );
    if (timed) {
      const outcome: RunEndOutcome = failed
        ? { kind: "error", ...failed, exitCode: printed.exitCode }
        : { kind: "ok" };
      const grace = await callHost.deadline.runEnd({ cancelledQuietly });
      await reportRunEnd(
        timed.hook,
        {
          command: record.command?.path ?? null,
          outcome,
          cliVersion: cli.version,
          startedAt: timed.startedAt,
          dryRun: record.dryRun,
        },
        {
          startedWait: timed.startedWait,
          clock: host.clock,
          configDir: async () => {
            const source = await envSource(host.env, host.envFile, host.cwd);
            return () => configDir(cli, source);
          },
          log: host.log,
          fetchUnder: (signal, hookLog) => createFetch(host.sendWith(hookLog), signal, cli),
          measure: host.waitClock,
          grace,
        },
      );
    }
    return printed;
  }

  return {
    call,
    schema: () => describeGroup(groupMeta(catalog, []), catalog.tree.commands),
  };
}
