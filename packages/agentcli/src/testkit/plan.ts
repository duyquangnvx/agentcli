import { z } from "zod";

import { jsonOrUndefined } from "../internal/json.ts";
import { RequirementFields } from "../internal/requirement-fields.ts";
import { CONFIRM, carriesConfirm, carriesDryRun, DRY_RUN, withFlags } from "./argv-flags.ts";
import type { CheckId, Failure } from "./findings.ts";
import type { Limits } from "./limits.ts";

export type PublishedErrors = Readonly<Record<string, { readonly exitCode: number }>>;

export interface PublishedExample {
  readonly line: string;
  readonly argv: readonly string[];
}

export interface PublishedCommand {
  readonly command: string;
  readonly effect: "read" | "write" | "destructive";
  readonly list?: { readonly limit: number } | undefined;
  readonly target?: string | undefined;
  readonly job?: { readonly resume: string } | undefined;
  readonly errors?: PublishedErrors | undefined;
  readonly examples?: readonly PublishedExample[] | undefined;
  readonly requires?: unknown;
  readonly output?: unknown;
  readonly applied?: unknown;
}

export interface CliSchema {
  readonly globalFlags?: Readonly<Record<string, unknown>> | undefined;
  readonly errors: PublishedErrors;
  readonly commands: readonly PublishedCommand[];
}

const PublishedErrors = z.record(z.string(), z.object({ exitCode: z.number() }));

const PublishedCommand = z.object({
  command: z.string(),
  effect: z.enum(["read", "write", "destructive"]),
  list: z.object({ limit: z.number() }).optional(),
  target: z.string().optional(),
  job: z.object({ resume: z.string() }).optional(),
  errors: PublishedErrors.optional(),
  examples: z.array(z.object({ line: z.string(), argv: z.array(z.string()) })).optional(),
  requires: z.unknown().optional(),
  output: z.unknown().optional(),
  applied: z.unknown().optional(),
});

const requiresProblems = (commands: readonly PublishedCommand[]): Failure[] =>
  commands
    .filter(
      ({ requires }) => requires !== undefined && !RequirementFields.safeParse(requires).success,
    )
    .map(({ command, requires }) => ({
      check: "schema",
      argv: ["--schema"],
      expected: `${command}'s requires as an object whose fields are strings or lists of strings`,
      actual: JSON.stringify(requires),
    }));

const CliSchema: z.ZodType<CliSchema> = z.object({
  globalFlags: z.record(z.string(), z.unknown()).optional(),
  errors: PublishedErrors,
  commands: z.array(PublishedCommand),
});

export function cliSchemaOf(text: string): CliSchema | undefined {
  const parsed = CliSchema.safeParse(jsonOrUndefined(text));
  return parsed.success ? parsed.data : undefined;
}

/** What `--schema` published about the command a call runs. */
export interface Published {
  readonly schema: CliSchema;
  readonly command: PublishedCommand;
}

export interface Deadline {
  readonly check: Extract<CheckId, "deadline" | "job-wait">;
  readonly ms: number;
}

export const callDeadline = (limits: Pick<Limits, "callDeadlineMs">): Deadline => ({
  check: "deadline",
  ms: limits.callDeadlineMs,
});

const UNKNOWN_COMMAND = "agentcli-testkit-unknown-command";
const UNKNOWN_FLAG = "--agentcli-testkit-unknown-flag";
const LIST_LIMIT = ["--limit", "1"];
const NO_WAIT = ["--wait", "0"];

/** One runnable example and the calls the testkit derives from it. */
export interface Example {
  readonly published: Published;
  /** The example with `--dry-run` for a write or destructive command and `--wait 0` for a job. */
  readonly argv: readonly string[];
  readonly read: boolean;
  /** With `--limit 1`, for the first example of a read List Command. */
  readonly limited: readonly string[] | undefined;
  /** Without `--dry-run`, for a destructive command, to see it refused. */
  readonly unconfirmed: readonly string[] | undefined;
  readonly deadline: Deadline;
}

export interface Plan {
  readonly usage: readonly (readonly string[])[];
  readonly examples: readonly Example[];
  /** Examples the testkit will not run, and why. */
  readonly problems: readonly Failure[];
}

/** The calls to make from a parsed `--schema`, leaving out the commands in `skip`. */
export function plan(
  schema: CliSchema,
  skip: ReadonlySet<string>,
  limits: Pick<Limits, "callDeadlineMs" | "jobWaitMs">,
): Plan {
  const jobDeadline: Deadline = { check: "job-wait", ms: limits.jobWaitMs };
  const authored = schema.commands
    .filter((command) => !skip.has(command.command))
    .flatMap((command) =>
      examplesOrBareCall(command).map(({ argv, line }) => ({
        command,
        argv,
        line,
        runs: commandRunBy(schema, argv),
      })),
    );
  const confirming = (a: (typeof authored)[number]): boolean =>
    a.command.effect === "destructive" && carriesConfirm(a.argv);
  const dryRunning = (a: (typeof authored)[number]): boolean =>
    a.command.effect !== "read" && carriesDryRun(a.argv);
  const runnable = authored.filter(
    (a) => a.runs === a.command.command && !confirming(a) && !dryRunning(a),
  );
  return {
    usage: usageArgvs(schema),
    examples: runnable.map(({ command, argv }, index): Example => {
      const read = command.effect === "read";
      const first = runnable.findIndex((a) => a.command === command) === index;
      const noWait = command.job === undefined ? [] : NO_WAIT;
      return {
        published: { schema, command },
        argv: withFlags(command, argv, [...(read ? [] : [DRY_RUN]), ...noWait]),
        read,
        limited:
          read && first && command.list !== undefined
            ? withFlags(command, argv, [...LIST_LIMIT, ...noWait])
            : undefined,
        unconfirmed:
          command.effect === "destructive" ? withFlags(command, argv, noWait) : undefined,
        deadline: command.job === undefined ? callDeadline(limits) : jobDeadline,
      };
    }),
    problems: [
      ...requiresProblems(schema.commands),
      ...authored
        .filter((a) => a.runs !== a.command.command)
        .map(({ command, argv, line, runs }): Failure => ({
          check: "schema",
          argv,
          expected: `an example of ${command.command} whose argv runs ${command.command}`,
          actual: `${line}, whose argv runs ${runs ?? "no command"}`,
        })),
      ...authored
        .filter((a) => a.runs === a.command.command && dryRunning(a))
        .map(({ command, argv, line }): Failure => ({
          check: "schema",
          argv,
          expected: `an example of ${command.command} without ${DRY_RUN}, which the testkit adds`,
          actual: line,
        })),
      ...authored
        .filter((a) => a.runs === a.command.command && confirming(a))
        .map(({ argv, line }): Failure => ({
          check: "destructive-guard",
          argv,
          expected: `a destructive example without ${CONFIRM}`,
          actual: line,
        })),
    ],
  };
}

/** An unknown command and an unknown flag, named so that no command or global flag in `schema` takes them. */
export function usageArgvs(schema?: CliSchema): string[][] {
  const taken = new Set([
    ...Object.keys(schema?.globalFlags ?? {}),
    ...(schema?.commands ?? []).map((c) => c.command.split(" ")[0] ?? ""),
  ]);
  const unused = (name: string): string => {
    let candidate = name;
    for (let n = 2; taken.has(candidate); n++) candidate = `${name}-${n}`;
    return candidate;
  };
  return [[unused(UNKNOWN_COMMAND)], [unused(UNKNOWN_FLAG)]];
}

function examplesOrBareCall(command: PublishedCommand): readonly PublishedExample[] {
  const examples = command.examples ?? [];
  return examples.length > 0
    ? examples
    : [{ argv: command.command.split(" "), line: command.command }];
}

export function commandRunBy(schema: CliSchema, argv: readonly string[]): string | undefined {
  return schema.commands
    .map((command) => command.command.split(" "))
    .filter((path) => path.every((word, i) => argv[i] === word))
    .reduce<string[] | undefined>(
      (longest, path) => (path.length > (longest?.length ?? 0) ? path : longest),
      undefined,
    )
    ?.join(" ");
}
