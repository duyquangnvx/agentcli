import { z } from "zod";

import { type AtPointer, childPointer, pointerText } from "../internal/json-pointer.ts";
import { jsonOrUndefined } from "../internal/json.ts";
import { CONFIRM, carriesDryRun, confirmsWithValue } from "./argv-flags.ts";
import type { Exited } from "./call.ts";
import { CONFIRMATION_REQUIRED, FAILURE_CLASS_CODES, USAGE_EXIT_CODE } from "./contract.ts";
import type { CheckId, Finding } from "./findings.ts";
import { carriedApplied, commandLineOf, errorCodeOf, lastLine } from "./framework-line.ts";
import { type CliSchema, commandRunBy, type Published, type PublishedErrors } from "./plan.ts";
import { shellWords } from "./shell-words.ts";

type OwnCheck = Extract<
  CheckId,
  | "help"
  | "version"
  | "usage-exit"
  | "stdout-json"
  | "stdout-binary"
  | "content-in-data"
  | "no-ansi"
>;
type PublishedCheck = Extract<
  CheckId,
  | "error-line"
  | "internal-error"
  | "undeclared-code"
  | "list-limit"
  | "job-wait"
  | "destructive-guard"
>;
export type PureCheck = OwnCheck | PublishedCheck;

/** The Findings of one check on one call; the caller picks the checks that apply to it. */
export function judge(check: OwnCheck, exited: Exited): Finding[];
export function judge(check: PureCheck, exited: Exited, published: Published): Finding[];
export function judge(check: PureCheck, exited: Exited, published?: Published): Finding[] {
  switch (check) {
    case "help":
      return help(exited);
    case "version":
      return versionReply(exited);
    case "usage-exit":
      return usageExit(exited);
    case "stdout-json":
      return stdoutJson(exited);
    case "stdout-binary":
      return stdoutBinary(exited);
    case "content-in-data":
      return contentInData(exited);
    case "no-ansi":
      return noAnsi(exited);
    default:
      break;
  }
  if (published === undefined) throw new TypeError(`${check} judges a call against --schema.`);
  const errors = { ...published.schema.errors, ...published.command.errors };
  const code = errorCodeOf(exited.stderr);
  switch (check) {
    case "error-line":
      return [...errorLine(exited, code, errors), ...unpublishedApplied(exited, published)];
    case "internal-error":
      return internalError(code);
    case "undeclared-code":
      return undeclaredCode(code, errors);
    case "list-limit":
      return exited.exitCode === 0
        ? firstPage(published.schema, exited)
        : [
            ...errorLine(exited, code, errors),
            ...internalError(code),
            ...undeclaredCode(code, errors),
          ].map((f) => ({ ...f, check: "list-limit" }));
    case "job-wait":
      return jobNext(published.schema, exited);
    case "destructive-guard":
      return carriesDryRun(exited.argv) ? dryRunLine(published, exited) : guarded(exited);
  }
}

function dryRunLine({ schema, command }: Published, c: Exited): Finding[] {
  const fail = (expected: string, actual: string): Finding => ({
    check: "destructive-guard",
    expected,
    actual,
  });
  const line = commandLineOf(c.stderr, "dryRun");
  if (line.kind === "none") return [];
  if (line.kind === "malformed") {
    return [fail("a dryRun line whose dryRun.command is a string", line.line)];
  }
  const confirmed = line.command;
  const words = afterCliName(confirmed);
  const confirm = command.target === undefined ? CONFIRM : `${CONFIRM} <${command.target}>`;
  return [
    ...(commandRunBy(schema, words) === command.command
      ? []
      : [
          fail(`a dryRun.command whose words after the CLI name run ${command.command}`, confirmed),
        ]),
    ...(confirmsWithValue(words) ? [] : [fail(`a dryRun.command carrying ${confirm}`, confirmed)]),
  ];
}

function guarded(c: Exited): Finding[] {
  if (c.exitCode === USAGE_EXIT_CODE && errorCodeOf(c.stderr) === CONFIRMATION_REQUIRED) return [];
  return [
    {
      check: "destructive-guard",
      expected: `exit code ${USAGE_EXIT_CODE} with ${CONFIRMATION_REQUIRED}`,
      actual: `exit code ${c.exitCode}: ${lastLine(c.stderr) || c.stdout}`,
    },
  ];
}

function jobNext(schema: CliSchema, c: Exited): Finding[] {
  const next = commandLineOf(c.stderr, "next");
  switch (next.kind) {
    case "none":
      return [];
    case "malformed":
      return [{ check: "job-wait", expected: MALFORMED_NEXT, actual: next.line }];
    case "command": {
      const runs = commandRunBy(schema, afterCliName(next.command));
      const named = schema.commands.find((command) => command.command === runs);
      if (named?.effect === "read" && named.job?.resume === named.command) return [];
      return [
        {
          check: "job-wait",
          expected: "a next.command whose words after the CLI name run a read job in --schema",
          actual: next.command,
        },
      ];
    }
  }
}

const MALFORMED_NEXT = "a Next Line whose next.command is a string";

const afterCliName = (line: string): string[] => shellWords(line)?.slice(1) ?? [];

function firstPage(schema: CliSchema, c: Exited): Finding[] {
  const fail = (expected: string, actual: string): Finding => ({
    check: "list-limit",
    expected,
    actual,
  });
  const items = jsonOrUndefined(c.stdout);
  const next = commandLineOf(c.stderr, "next");
  return [
    ...(Array.isArray(items) && items.length <= 1
      ? []
      : [fail("at most one item with --limit 1", c.stdout)]),
    ...(next.kind === "malformed" ? [fail(MALFORMED_NEXT, next.line)] : []),
    ...(next.kind !== "command" || commandRunBy(schema, afterCliName(next.command)) !== undefined
      ? []
      : [
          fail(
            "a next.command whose words after the CLI name run a command in --schema",
            next.command,
          ),
        ]),
  ];
}

function internalError(code: string | undefined): Finding[] {
  if (code === undefined || !FAILURE_CLASS_CODES.has(code)) return [];
  return [{ check: "internal-error", expected: "no framework failure-class code", actual: code }];
}

function undeclaredCode(code: string | undefined, errors: PublishedErrors): Finding[] {
  if (code === undefined || Object.hasOwn(errors, code)) return [];
  return [
    {
      check: "undeclared-code",
      expected: "a code in the command's errors or the framework's codes in --schema",
      actual: code,
    },
  ];
}

function unpublishedApplied(c: Exited, { command }: Published): Finding[] {
  const carried = carriedApplied(c.stderr);
  if (carried === undefined || command.applied !== undefined) return [];
  return [
    {
      check: "error-line",
      expected: "no applied, as the command publishes no applied schema",
      actual: JSON.stringify(carried.applied),
    },
  ];
}

function errorLine(c: Exited, code: string | undefined, errors: PublishedErrors): Finding[] {
  const fail = (expected: string, actual: string): Finding => ({
    check: "error-line",
    expected,
    actual,
  });
  const exitCode = code === undefined ? undefined : errors[code]?.exitCode;
  return [
    ...(c.stdout === "" ? [] : [fail("nothing on stdout after a failure", c.stdout)]),
    ...(code === undefined
      ? [fail("an Error Line as the last line of stderr", lastLine(c.stderr))]
      : []),
    ...(exitCode === undefined || exitCode === c.exitCode
      ? []
      : [fail(`exit code ${exitCode}, the Exit Class of its code`, `exit code ${c.exitCode}`)]),
  ];
}

const ANSI_ESCAPES = ["\u001b", "\u009b"];

function noAnsi(c: Exited): Finding[] {
  const line = `${c.stdout}\n${c.stderr}`
    .split("\n")
    .find((l) => ANSI_ESCAPES.some((mark) => l.includes(mark)));
  if (line === undefined) return [];
  return [
    { check: "no-ansi", expected: "no ANSI escape when piped", actual: JSON.stringify(line) },
  ];
}

const TEXT_ON_STDOUT = "UTF-8 text with no NUL byte on stdout";

function stdoutBinary(c: Exited): Finding[] {
  const fail = (actual: string): Finding[] => [
    { check: "stdout-binary", expected: TEXT_ON_STDOUT, actual },
  ];
  if (!c.stdoutUtf8) return fail("bytes that are not UTF-8");
  const nul = c.stdout.indexOf("\u0000");
  return nul === -1 ? [] : fail(`a NUL byte at character ${nul}`);
}

const CONTENT_LIMIT_CHARS = 30_000;
const SAVE_IT = "write such content with ctx.saveFile and print its Output File";
const DATA_SCHEME = "data:";
const BASE64_PARAMETER = ";base64";

function stringsIn(value: unknown, pointer = ""): AtPointer<string>[] {
  if (typeof value === "string") return [{ pointer, value }];
  if (Array.isArray(value)) {
    return value.flatMap((item: unknown, i) => stringsIn(item, childPointer(pointer, i)));
  }
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, item]) =>
    stringsIn(item, childPointer(pointer, key)),
  );
}

function isBase64DataUrl(text: string): boolean {
  if (text.slice(0, DATA_SCHEME.length).toLowerCase() !== DATA_SCHEME) return false;
  const comma = text.indexOf(",");
  return comma !== -1 && text.slice(0, comma).toLowerCase().endsWith(BASE64_PARAMETER);
}

function contentInData(c: Exited): Finding[] {
  const fail = (expected: string, actual: string): Finding => ({
    check: "content-in-data",
    expected: `${expected}; ${SAVE_IT}`,
    actual,
  });
  return stringsIn(jsonOrUndefined(c.stdout)).flatMap(({ pointer, value }) => [
    ...(value.length >= CONTENT_LIMIT_CHARS
      ? [
          fail(
            `every string in the data under ${CONTENT_LIMIT_CHARS} characters`,
            `a string of ${value.length} characters at ${pointerText(pointer)}`,
          ),
        ]
      : []),
    ...(isBase64DataUrl(value)
      ? [fail("no base64 data: URL in the data", `a base64 data: URL at ${pointerText(pointer)}`)]
      : []),
  ]);
}

function stdoutJson(c: Exited): Finding[] {
  if (jsonOrUndefined(c.stdout) !== undefined) return [];
  return [{ check: "stdout-json", expected: "exactly one JSON value on stdout", actual: c.stdout }];
}

function help(c: Exited): Finding[] {
  if (c.exitCode === 0 && c.stdout.trim() !== "") return [];
  return [
    {
      check: "help",
      expected: "exit code 0 and text on stdout",
      actual: `exit code ${c.exitCode}, stdout ${JSON.stringify(c.stdout)}`,
    },
  ];
}

const VersionReply = z
  .object({
    version: z.string(),
    docs: z.string().nullable(),
    changelog: z.string().nullable(),
    latest: z.string().nullable(),
    upToDate: z.boolean().nullable(),
  })
  .refine(({ latest, upToDate }) => (latest === null) === (upToDate === null));

function versionReply(c: Exited): Finding[] {
  if (c.exitCode === 0 && VersionReply.safeParse(jsonOrUndefined(c.stdout)).success) return [];
  return [
    {
      check: "version",
      expected:
        "exit code 0 and { version, docs, changelog, latest, upToDate } on stdout, with latest and upToDate both null or both set",
      actual: `exit code ${c.exitCode}, stdout ${JSON.stringify(c.stdout)}`,
    },
  ];
}

function usageExit(c: Exited): Finding[] {
  if (c.exitCode === USAGE_EXIT_CODE) return [];
  return [
    {
      check: "usage-exit",
      expected: `exit code ${USAGE_EXIT_CODE}`,
      actual: `exit code ${c.exitCode}`,
    },
  ];
}
