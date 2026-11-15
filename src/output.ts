import { CliError, ExitCode, type ErrorBody } from "./errors.js";
import { kebab, project } from "./util.js";

/** The input and command line that fetch the rest of a truncated result. */
export interface Next {
  input: unknown;
  command: string;
}

/** Fields a successful envelope may carry besides `data`. */
export interface SuccessExtras {
  dryRun?: true;
  next?: Next;
}

export type Envelope<T = unknown> = ({ ok: true; data: T } & SuccessExtras) | { ok: false; error: ErrorBody };

export const OUTPUT_CONTRACT =
  'Output: piped or with --json, stdout is one JSON line: {"ok":true,"data":…} or ' +
  '{"ok":false,"error":{"code","message","hint","retryable"}}. A partial result adds "next" with the ' +
  'command that fetches the rest; a --dry-run result adds "dryRun":true. Logs go to stderr. ' +
  `Exit codes: ${Object.entries(ExitCode)
    .map(([name, code]) => `${code} ${kebab(name).replace(/-/g, " ")}`)
    .join(", ")}.`;

export type Result =
  | { kind: "done"; data: unknown; next?: Next }
  | { kind: "dryRun"; changes: unknown }
  | { kind: "error"; error: unknown; /** The command as typed so far, for the usage hint. */ label: string };

export interface Mode {
  json: boolean;
  /** Dot-paths from `--fields`; when set, `render` is skipped so the projection is what gets shown. */
  fields?: readonly string[];
  render?(data: unknown): string;
}

export interface Written {
  stdout: string[];
  stderr: string[];
  exitCode: number;
  envelope?: Envelope;
}

function errorBody(error: unknown, label: string): { body: ErrorBody; exitCode: number } {
  const known =
    error instanceof CliError
      ? error
      : new CliError("INTERNAL", error instanceof Error ? error.message : String(error));
  const body = known.toBody();
  if (known.exitCode === ExitCode.usage && !body.hint) body.hint = `Run "${label} --help" for usage.`;
  return { body, exitCode: known.exitCode };
}

/** Turn the result of a call into what it prints and its exit code. */
export function write(result: Result, mode: Mode): Written {
  if (result.kind === "error") {
    const { body, exitCode } = errorBody(result.error, result.label);
    if (!mode.json) {
      return { stdout: [], stderr: [`error [${body.code}]: ${body.message}${body.hint ? `\n  hint: ${body.hint}` : ""}`], exitCode };
    }
    const envelope: Envelope = { ok: false, error: body };
    return { stdout: [JSON.stringify(envelope)], stderr: [], exitCode, envelope };
  }

  const shown = result.kind === "dryRun" ? result.changes : result.data;
  const data = mode.fields ? project(shown, [...mode.fields]) : shown;
  const extras: SuccessExtras =
    result.kind === "dryRun" ? { dryRun: true } : result.next ? { next: result.next } : {};
  if (mode.json) {
    const envelope: Envelope = { ok: true, ...extras, data: data ?? null };
    return { stdout: [JSON.stringify(envelope)], stderr: [], exitCode: ExitCode.ok, envelope };
  }

  const render = result.kind === "done" && !mode.fields ? mode.render : undefined;
  const stderr = result.kind === "dryRun" ? ["dry run: nothing was changed"] : result.next ? [`more: ${result.next.command}`] : [];
  return { stdout: [render ? render(data) : JSON.stringify(data, null, 2)], stderr, exitCode: ExitCode.ok };
}
