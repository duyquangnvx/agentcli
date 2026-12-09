import { hasHelpAlias, readWords, type Words } from "./command-line.ts";
import type { CommandTree } from "./command.ts";
import { type Compiled, type CompiledTree, compileTree } from "./compile.ts";
import { configDir } from "./config-dir.ts";
import { type CallDeadline, Cancelled, watchDeadline } from "./deadline.ts";
import { envSource } from "./env.ts";
import { type CliError, classify, type WayBack } from "./errors.ts";
import { createFetch } from "./fetch.ts";
import type { SwitchName } from "./global-flags.ts";
import { helpTopicOf } from "./help-topic.ts";
import {
  type CliDescription,
  commandHelp,
  describeCommand,
  describeGroup,
  type GroupMeta,
  groupHelp,
  topicHelp,
  usageHint,
} from "./help.ts";
import type { Layout } from "./internal/layout.ts";
import type { CallSurroundings, Relaunch } from "./internal/surroundings.ts";
import { type LatestKnown, type UpdateCache, updateCacheOf } from "./internal/update-check.ts";
import { invoke, type Reply, type Runtime } from "./invoke.ts";
import type { AppliedPart } from "./outcome.ts";
import { type Mode, type Printed, print } from "./output.ts";
import type { CliInfo } from "./package.ts";
import { type OnRunEnd, type RunEndOutcome, reportRunEnd } from "./run-end.ts";
import {
  isUpdateCheckCall,
  latestForVersion,
  runUpdateCheck,
  type UpdateCheckSite,
  updateCheckIn,
} from "./update-check.ts";

/** What a call is given by where it runs: its streams, signals, environment and files; `log` takes stderr's lines as the call writes them. */
export interface Host extends Pick<
  Runtime,
  "log" | "readStdin" | "env" | "envFile" | "signal" | "replaced" | "clock" | "waitClock" | "cwd"
> {
  readonly isTTY: boolean;
  readonly columns: number | undefined;
  readonly relaunch: Relaunch | undefined;
  readonly home: string | undefined;
  readonly sendWith: (log: (message: string) => void) => typeof fetch;
  readonly failedBeforeCall?: CliError | undefined;
}

/** How a call ended: its exit code, the lines left to print, stderr's after every line it logged and stdout's once those have left, and the Framework Line's value. */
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

interface CallHost
  extends
    Omit<Runtime, "cli" | "compiledOf" | "started" | "applied" | "deadline">,
    Pick<Host, "failedBeforeCall"> {
  readonly deadline: CallDeadline;
  readonly layout: Layout;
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

async function groupReply(
  catalog: Catalog,
  path: readonly string[],
  switches: ReadonlySet<SwitchName>,
  host: CallHost,
): Promise<Reply> {
  const { cli, update } = catalog;
  if (switches.has("version")) {
    const known = await latestForVersion(cli, update, {
      env: host.env,
      cache: host.surroundings.updateCache,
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
  return {
    outcome: { kind: "help", text: groupHelp(meta, path, under(catalog, path), host.layout) },
  };
}

function commandReply(
  cli: CliInfo,
  command: Compiled,
  switches: ReadonlySet<SwitchName>,
  envFile: string | undefined,
  how: Layout,
  helpAlias: boolean,
): Reply | undefined {
  if (switches.has("schema")) {
    return { outcome: { kind: "done", data: describeCommand(cli, command) } };
  }
  if (switches.has("help")) {
    return {
      outcome: { kind: "help", text: commandHelp({ ...cli, envFile, helpAlias }, command, how) },
    };
  }
  return undefined;
}

async function answer(
  words: Words,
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
    const topic = helpTopicOf(host.surroundings.argv, catalog.commands, cli.name);
    if (topic) {
      return {
        outcome: { kind: "help", text: topicHelp(topic, catalog.tree.commands, host.layout) },
      };
    }
    if (!read.ok) throw read.failure;
    const { parsed } = read;
    const switches = words.helpAlias
      ? new Set<SwitchName>([...parsed.switches, "help"])
      : parsed.switches;
    if (!command) return await groupReply(catalog, path, switches, host);
    const reply = commandReply(
      cli,
      command,
      switches,
      host.envFile,
      host.layout,
      hasHelpAlias(catalog.commands),
    );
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

async function recordOf(words: Words, catalog: Catalog, host: CallHost): Promise<CallRecord> {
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
  const recorded = (reply: Reply): CallRecord => ({ ...learnt, ...reply });
  try {
    if (host.failedBeforeCall) {
      const failure = classify(host.failedBeforeCall, {}, catalog.cli.name);
      return recorded({ outcome: { kind: "failed", failure } });
    }
    return await Promise.race([
      answer(words, catalog, host, learn).then(recorded),
      host.deadline.expired.then((outcome) => recorded({ outcome })),
    ]);
  } finally {
    host.deadline.stop();
  }
}

const MAX_HELP_COLUMNS = 100;
const DEFAULT_COLUMNS = 80;

const isSet = (value: string | undefined): boolean => value !== undefined && value !== "";

function layoutFor({ isTTY, columns, env }: Host): Layout {
  return {
    columns: isTTY ? Math.min(columns ?? DEFAULT_COLUMNS, MAX_HELP_COLUMNS) : undefined,
    color: !isSet(env.NO_COLOR) && (isTTY || isSet(env.FORCE_COLOR)),
  };
}

function callHostOf(
  host: Host,
  argv: readonly string[],
  updateCache: UpdateCache | undefined,
): CallHost {
  const surroundings: CallSurroundings = {
    argv,
    env: host.env,
    isTTY: host.isTTY,
    relaunch: host.relaunch,
    updateCache,
  };
  return {
    ...host,
    fetch: host.sendWith(host.log),
    deadline: watchDeadline(host.signal, host.waitClock),
    layout: layoutFor(host),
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
  const { onRunEnd, ...checked } = site;
  const catalog = catalogOf(checked);
  const { cli } = checked;

  async function checkForUpdate(
    update: UpdateCheckSite,
    host: Host,
    cache: UpdateCache | undefined,
  ): Promise<void> {
    const checkTree = { [UPDATE_CHECK_PATH]: update.check };
    const checkCatalog = catalogOf({
      ...checked,
      commands: checkTree,
      tree: compileTree(checkTree),
    });
    const argv = [UPDATE_CHECK_PATH];
    const ignore = () => undefined;
    await runUpdateCheck(cli, update, {
      env: host.env,
      cache,
      signal: host.signal,
      clock: host.clock,
      waitClock: host.waitClock,
      run: async (signal) => {
        const words = readWords(checkTree, argv, cli.name, checkCatalog.compiledAt);
        const quiet = { ...host, signal, isTTY: false, relaunch: undefined, log: ignore };
        const { outcome } = await recordOf(words, checkCatalog, callHostOf(quiet, argv, cache));
        return outcome;
      },
    });
  }

  async function call(argv: readonly string[], host: Host): Promise<Ended> {
    const { update } = catalog;
    const updateCache = updateCacheOf(cli.name, host.env, host.home);
    if (update && cli.packageDir !== null && isUpdateCheckCall(argv, host.env)) {
      await checkForUpdate(update, host, updateCache);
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
    const callHost = callHostOf({ ...host, log }, argv, updateCache);
    const record = await recordOf(words, catalog, callHost);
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
