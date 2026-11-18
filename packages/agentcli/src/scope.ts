import type { z } from "zod";
import {
  type Compiled,
  type CompiledEnv,
  type CompiledResource,
  type EnvValues,
  envOf,
  type Used,
} from "./compile.ts";
import { CliError } from "./errors.ts";
import { type CtxFetch, readOnly } from "./fetch.ts";
import type { Outcome, SignalName } from "./output.ts";
import type { Resource } from "./resource.ts";

/** How long a call may take to end on its own after a signal, before it exits 130 or 143. */
export const ABORT_GRACE_MS = 2000;

/** How long each `dispose` may take before the call moves on without it. */
export const DISPOSE_GRACE_MS = 2000;

/** The signal a cancelled call names: its abort reason, `"SIGINT"` or else `"SIGTERM"`. */
export const signalOf = (signal: AbortSignal): SignalName =>
  signal.reason === "SIGINT" ? "SIGINT" : "SIGTERM";

/** The resources a call creates: those its command uses, except replaced ones and those only they use. */
export function activeResources(
  command: Compiled,
  replaced: ReadonlyMap<Resource, unknown>,
): readonly CompiledResource[] {
  const byResource = new Map(command.resources.map((each) => [each.resource, each]));
  const reached = new Set<Resource>();
  const reach = (used: readonly Used[]): void => {
    for (const [, resource] of used) {
      if (replaced.has(resource) || reached.has(resource)) continue;
      reached.add(resource);
      reach(byResource.get(resource)?.uses ?? []);
    }
  };
  reach(command.uses);
  return command.resources.filter(({ resource }) => reached.has(resource));
}

/** The environment a call reads: its command's own and each created resource's. */
export const activeEnv = (command: Compiled, resources: readonly CompiledResource[]): CompiledEnv =>
  envOf([command.ownEnv, ...resources.map(({ env }) => env)].filter((env) => env !== undefined));

export interface ScopeOptions {
  /** In creation order. */
  readonly resources: readonly CompiledResource[];
  readonly replaced: ReadonlyMap<Resource, unknown>;
  /** Each declaration's parsed variables. */
  readonly env: ReadonlyMap<z.ZodObject, EnvValues>;
  readonly fetch: CtxFetch;
  readonly signal: AbortSignal;
  readonly log: (message: string) => void;
}

/** What the command's runner gets from the scope. */
export interface Scope {
  /** The values of `uses`, as Context fields. */
  values(uses: readonly Used[]): Readonly<Record<string, unknown>>;
  /** Runs `plan`, with every resource's `fetch` read-only meanwhile. */
  planning<T>(plan: () => Promise<T>): Promise<T>;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

interface Created {
  readonly resource: CompiledResource;
  readonly value: unknown;
}

/** Ends once `dispose` does, or once its grace runs out; logs either failure, never throws. */
async function disposeOne({ resource, value }: Created, log: (m: string) => void): Promise<void> {
  const { dispose, name } = resource;
  if (!dispose) return;
  const grace = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<"expired">((resolve) => {
    timer = setTimeout(() => {
      grace.abort();
      resolve("expired");
    }, DISPOSE_GRACE_MS);
  });
  try {
    const ended = await Promise.race([
      Promise.resolve(dispose(value, { log, signal: grace.signal })).then(() => "done" as const),
      expired,
    ]);
    if (ended === "expired") {
      log(`Resource "${name}" was not disposed within ${DISPOSE_GRACE_MS} ms; moving on.`);
    }
  } catch (error) {
    log(`Resource "${name}" failed to dispose: ${messageOf(error)}`);
  } finally {
    clearTimeout(timer);
  }
}

interface Grace {
  /** Settles with the cancelled outcome once the signal has waited out `ABORT_GRACE_MS`. */
  readonly expired: Promise<Outcome>;
  stop(): void;
}

function abortGrace(signal: AbortSignal): Grace {
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const expired = new Promise<Outcome>((resolve) => {
    onAbort = () => {
      timer = setTimeout(
        () => resolve({ kind: "cancelled", signal: signalOf(signal) }),
        ABORT_GRACE_MS,
      );
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  return {
    expired,
    stop: () => {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener("abort", onAbort);
    },
  };
}

/**
 * Creates the resources in order, runs `work`, and disposes them in reverse, however it ends.
 * A signal stops creation; a call still running `ABORT_GRACE_MS` after it ends cancelled.
 */
export async function inScope(
  options: ScopeOptions,
  work: (scope: Scope) => Promise<Outcome>,
): Promise<Outcome> {
  const { signal, log } = options;
  const values = new Map<Resource, unknown>(options.replaced);
  let created: readonly Created[] = [];
  let closing: Promise<void> | undefined;
  let planning = false;
  const fetch: CtxFetch = (input, init) =>
    (planning ? readOnly(options.fetch) : options.fetch)(input, init);
  const valuesOf = (uses: readonly Used[]): Readonly<Record<string, unknown>> =>
    Object.fromEntries(uses.map(([key, resource]) => [key, values.get(resource)]));
  const scope: Scope = {
    values: valuesOf,
    async planning(plan) {
      planning = true;
      try {
        return await plan();
      } finally {
        planning = false;
      }
    },
  };
  const close = (): Promise<void> => {
    closing ??= (async () => {
      for (const each of [...created].reverse()) await disposeOne(each, log);
    })();
    return closing;
  };

  const run = async (): Promise<Outcome> => {
    for (const resource of options.resources) {
      if (signal.aborted || closing) return { kind: "cancelled", signal: signalOf(signal) };
      const value = await resource.create({
        ...valuesOf(resource.uses),
        env: (resource.env && options.env.get(resource.env)) ?? {},
        log,
        fetch,
        signal,
        fail: (code, message, failOptions) => new CliError(code, message, failOptions),
      });
      if (closing) return { kind: "cancelled", signal: signalOf(signal) };
      values.set(resource.resource, value);
      created = [...created, { resource, value }];
    }
    if (signal.aborted) return { kind: "cancelled", signal: signalOf(signal) };
    return work(scope);
  };

  const grace = abortGrace(signal);
  const running = run();
  try {
    const outcome = await Promise.race([running, grace.expired]);
    if (outcome.kind === "cancelled") {
      // The command may still settle after the call ended; the CLI's log drops what it says then.
      running.catch((error: unknown) => log(`The cancelled command failed: ${messageOf(error)}`));
    }
    return outcome;
  } finally {
    grace.stop();
    await close();
  }
}
