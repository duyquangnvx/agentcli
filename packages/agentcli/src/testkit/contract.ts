export const USAGE_EXIT_CODE = 2;
export const SIGTERM_EXIT_CODE = 143;
export const CANCEL_GRACE_MS = 2_000;
export const DISPOSE_GRACE_MS = 2_000;
export const CONFIRMATION_REQUIRED = "CONFIRMATION_REQUIRED";

export const FAILURE_CLASS_CODES: ReadonlySet<string> = new Set([
  "INTERNAL",
  "OUTPUT_INVALID",
  "UNSAFE_METHOD_IN_PLAN",
]);

export const FRAMEWORK_LINE_KEYS: readonly ["error", "next", "dryRun"] = [
  "error",
  "next",
  "dryRun",
];
export const LINES_BEFORE_DATA: readonly ["next", "dryRun"] = ["next", "dryRun"];

export const VALUED_FLAGS: ReadonlySet<string> = new Set(["--limit", "--wait"]);
