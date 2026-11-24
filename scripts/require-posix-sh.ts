import { spawnSync } from "node:child_process";

const MISSING_SH =
  "The tests need a POSIX sh on PATH: some run a CLI through it, as an agent does. On Windows, add C:\\Program Files\\Git\\usr\\bin (from Git for Windows) to PATH, or run from Git Bash.";

export default function requirePosixSh(): void {
  const { error } = spawnSync("sh", ["-c", ":"]);
  if (error === undefined) return;
  if ("code" in error && error.code === "ENOENT") throw new Error(MISSING_SH);
  throw error;
}
