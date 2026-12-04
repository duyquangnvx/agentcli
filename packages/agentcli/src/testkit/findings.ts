export const CHECKS = [
  "deadline",
  "output-limit",
  "schema",
  "help",
  "version",
  "stdout-json",
  "stdout-binary",
  "content-in-data",
  "output-file",
  "error-line",
  "internal-error",
  "undeclared-code",
  "no-ansi",
  "usage-exit",
  "stdin-closed",
  "pipe-closed",
  "list-limit",
  "destructive-guard",
  "job-wait",
  "framework-line-first",
  "sigterm-grace",
] as const;
export type CheckId = (typeof CHECKS)[number];

export interface Failure {
  readonly check: CheckId;
  readonly argv: readonly string[];
  readonly expected: string;
  readonly actual: string;
}

export type Finding = Omit<Failure, "argv">;
