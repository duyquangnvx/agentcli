import type { z } from "zod";

import type { Context } from "./command.ts";
import {
  type Compiled,
  type CompiledEnv,
  type CompiledResource,
  type EnvValues,
  envOf,
  type Used,
} from "./compile.ts";
import { type CallDeadline, type Grace, signalOf } from "./deadline.ts";
import type { EnvOrigin } from "./env.ts";
import type { ErrorCodes } from "./errors.ts";
import { type CtxFetch, readOnly } from "./fetch.ts";
import { openFile } from "./files.ts";
import { messageOf } from "./internal/message.ts";
import { type CallSurroundings, SURROUNDINGS } from "./internal/surroundings.ts";
import type { Outcome, SignalName } from "./output.ts";
import type { Effect, Resource, ResourceContext } from "./resource.ts";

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
  reach(command.reaches);
  return command.resources.filter(({ resource }) => reached.has(resource));
}

/** The environment a call reads: its command's own and each created resource's. */
export const activeEnv = (command: Compiled, resources: readonly CompiledResource[]): CompiledEnv =>
  envOf([...command.ownEnv, ...resources.flatMap(({ env }) => (env ? [env] : []))]);

/** The Context fields a command and its resources share. */
type Shared = Pick<
  ResourceContext<ErrorCodes, EnvValues>,
  "log" | "fetch" | "signal" | "clock" | "cli" | "fail" | "commandLine"
>;

export interface ScopeOptions {
  /** In creation order. */
  readonly resources: readonly CompiledResource[];
  readonly replaced: ReadonlyMap<Resource, unknown>;
  /** Each declaration's parsed variables. */
  readonly env: ReadonlyMap<z.ZodObject, EnvValues>;
  readonly envFrom: (name: string) => EnvOrigin | undefined;
  readonly input: EnvValues;
  readonly effect: Effect;
  readonly surroundings: CallSurroundings;
  /** Its `fetch` is read-only while `plan` runs, for the command and its resources alike. */
  readonly shared: Shared;
  readonly deadline: Pick<CallDeadline, "adopt" | "track" | "disposing">;
}

/** What the command's runner gets from the scope. */
export interface Scope {
  /** The Context of a command with these `uses`, their values among its fields. */
  context(uses: readonly Used[]): Context<ErrorCodes, EnvValues>;
  /** Runs `plan`, with every `fetch` of the call read-only meanwhile. */
  planning<T>(plan: () => Promise<T>): Promise<T>;
  /** Throws `Cancelled` once the call is cancelled or the scope is closing; called right before `run`, `plan`, `apply` or the first check starts. */
  proceed(): void;
}

interface Created {
  readonly resource: CompiledResource;
  readonly value: Promise<unknown>;
}

/** Ends once `dispose` does; logs its failure, never throws. */
async function disposeOne(
  resource: CompiledResource,
  value: unknown,
  log: (m: string) => void,
  signal: AbortSignal,
): Promise<void> {
  const { dispose, name } = resource;
  if (!dispose) return;
  try {
    await dispose(value, { log, signal });
  } catch (error) {
    if (!signal.aborted) log(`Resource "${name}" failed to dispose: ${messageOf(error)}`);
  }
}

const createdValue = (value: Promise<unknown>): Promise<{ readonly value: unknown } | undefined> =>
  value.then(
    (created) => ({ value: created }),
    () => undefined,
  );

type Released = ReadonlySet<CompiledResource>;

async function disposeAll(
  created: readonly Created[],
  log: (m: string) => void,
  grace: Grace,
): Promise<Released> {
  const cut = new AbortController();
  let released: Released = new Set(
    created.flatMap(({ resource }) => (resource.dispose ? [] : [resource])),
  );
  let disposed: Released = released;
  const release = async (each: Created, users: readonly Promise<void>[]): Promise<void> => {
    await Promise.all(users);
    const settled = await createdValue(each.value);
    if (settled === undefined) {
      released = new Set([...released, each.resource]);
      disposed = new Set([...disposed, each.resource]);
      return;
    }
    if (cut.signal.aborted || grace.over()) return;
    released = new Set([...released, each.resource]);
    await disposeOne(each.resource, settled.value, log, cut.signal);
    disposed = new Set([...disposed, each.resource]);
  };
  const ended = created
    .toReversed()
    .reduce<ReadonlyMap<Resource, Promise<void>>>((started, each) => {
      const users = created
        .filter(({ resource }) => resource.uses.some(([, used]) => used === each.resource.resource))
        .flatMap(({ resource }) => started.get(resource.resource) ?? []);
      return new Map([...started, [each.resource.resource, release(each, users)]]);
    }, new Map());
  const disposing = created.flatMap(({ resource }) =>
    resource.dispose ? (ended.get(resource.resource) ?? []) : [],
  );
  if (disposing.length > 0) await grace.within(Promise.all(disposing));
  const left = created.toReversed().filter(({ resource }) => !disposed.has(resource));
  if (left.length > 0) cut.abort();
  for (const { resource } of left) {
    log(`Resource "${resource.name}" was not disposed within ${grace.ms} ms; moving on.`);
  }
  return released;
}

/** Thrown to stop a call that a signal cancelled before its command started. */
export class Cancelled extends Error {
  readonly signal: SignalName;

  constructor(signal: SignalName) {
    super(`The call was cancelled by ${signal}.`);
    this.name = "Cancelled";
    this.signal = signal;
  }
}

/** `work`, unless the signal comes first, as when reading a stdin that never ends. */
export function beforeSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Cancelled(signalOf(signal)));
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new Cancelled(signalOf(signal)));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([work, aborted]).finally(() => signal.removeEventListener("abort", onAbort));
}

/**
 * Creates the resources in order, runs `work`, and disposes them in reverse, however it ends.
 * A signal stops creation; the call's deadline closes the scope when its grace expires.
 */
export async function inScope(
  options: ScopeOptions,
  work: (scope: Scope) => Promise<Outcome>,
): Promise<Outcome> {
  const { signal, log } = options.shared;
  const values = new Map<Resource, unknown>(options.replaced);
  let created: readonly Created[] = [];
  let closing: Promise<Released> | undefined;
  let planning = false;
  const fetch: CtxFetch = (input, init) =>
    (planning ? readOnly(options.shared.fetch) : options.shared.fetch)(input, init);
  const shared: Shared = { ...options.shared, fetch };
  const valuesOf = (uses: readonly Used[]): Readonly<Record<string, unknown>> =>
    Object.fromEntries(uses.map(([key, resource]) => [key, values.get(resource)]));
  const scope: Scope = {
    context: (uses) => ({
      ...valuesOf(uses),
      ...shared,
      env: [...options.env.values()].reduce<EnvValues>((all, one) => ({ ...all, ...one }), {}),
      openFile,
    }),
    proceed() {
      if (signal.aborted || closing) throw new Cancelled(signalOf(signal));
    },
    async planning(plan) {
      planning = true;
      try {
        return await plan();
      } finally {
        planning = false;
      }
    },
  };
  const closingNow = (): Promise<Released> | undefined => closing;
  const close = (): Promise<Released> => {
    closing ??= disposeAll(created, log, options.deadline.disposing());
    return closing;
  };
  options.deadline.adopt(async () => {
    await close();
  });

  const run = async (): Promise<Outcome> => {
    for (const resource of options.resources) {
      if (signal.aborted || closing) return { kind: "cancelled", signal: signalOf(signal) };
      const creating = Promise.resolve(
        resource.create({
          ...valuesOf(resource.uses),
          ...shared,
          env: (resource.env && options.env.get(resource.env)) ?? {},
          envFrom: (name) => {
            if (!Object.hasOwn(resource.env?.shape ?? {}, name)) {
              throw new Error(
                `envFrom: expected a variable the Resource declares in env (${Object.keys(resource.env?.shape ?? {}).join(", ") || "none"}), got ${name}.`,
              );
            }
            return options.envFrom(name);
          },
          input: Object.fromEntries(
            Object.keys(resource.input?.shape ?? {}).flatMap((key) =>
              Object.hasOwn(options.input, key) ? [[key, options.input[key]]] : [],
            ),
          ),
          effect: options.effect,
          requires: resource.requires,
          [SURROUNDINGS]: options.surroundings,
        }),
      );
      if (resource.dispose) options.deadline.track(creating);
      created = [...created, { resource, value: creating }];
      const value = await creating;
      const closed = closingNow();
      if (closed) {
        const released = await closed;
        if (!released.has(resource)) {
          // Created past the scope's dispose grace: released all the same. Its logs come after the call ended, so the CLI drops them.
          const disposing = disposeAll(
            [{ resource, value: creating }],
            log,
            options.deadline.disposing(),
          );
          options.deadline.track(disposing);
          await disposing;
        }
        return { kind: "cancelled", signal: signalOf(signal) };
      }
      values.set(resource.resource, value);
    }
    if (signal.aborted) return { kind: "cancelled", signal: signalOf(signal) };
    return work(scope);
  };

  try {
    return await run();
  } finally {
    await close();
  }
}
