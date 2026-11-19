import { z } from "zod";

const LINE_END = /\r?\n$/;
const CR = "\r";

const ErrorLine = z.strictObject({
  error: z.strictObject({
    code: z.string(),
    message: z.string(),
    hint: z.string().optional(),
    details: z.unknown().optional(),
    retryable: z.boolean(),
  }),
});

const JsonObject = z.record(z.string(), z.unknown());
const NamesACommand = z.object({ command: z.string() });

export type CommandLine =
  | { readonly kind: "none" }
  | { readonly kind: "malformed"; readonly line: string }
  | { readonly kind: "command"; readonly command: string };

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export const hasKey = (value: unknown, key: string): boolean =>
  typeof value === "object" && value !== null && Object.hasOwn(value, key);

export function lastLine(text: string): string {
  return text.replace(LINE_END, "").split("\n").at(-1) ?? "";
}

export function lastJson(stderr: string): unknown {
  const last = lastLine(stderr);
  return last.includes(CR) ? undefined : parseJson(last);
}

export function errorCodeOf(stderr: string): string | undefined {
  const line = ErrorLine.safeParse(lastJson(stderr));
  return line.success ? line.data.error.code : undefined;
}

export function commandLineOf(stderr: string, key: "next" | "dryRun"): CommandLine {
  const last = JsonObject.safeParse(lastJson(stderr));
  if (!last.success || !Object.hasOwn(last.data, key)) return { kind: "none" };
  const named = NamesACommand.safeParse(last.data[key]);
  return named.success
    ? { kind: "command", command: named.data.command }
    : { kind: "malformed", line: lastLine(stderr) };
}
