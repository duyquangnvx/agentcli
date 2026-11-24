import { execFileSync } from "node:child_process";

const LEFTHOOK_BACKUP = "lefthook auto backup";

const git = (args: readonly string[]): readonly string[] =>
  execFileSync("git", args, { encoding: "utf8" }).split("\n").filter(Boolean);

const unstaged = new Set(git(["diff", "--name-only"]));
const partial = git(["diff", "--cached", "--name-only"]).filter((file) => unstaged.has(file));
const stashedByLefthook = git(["stash", "list", "--format=%gs"]).some((entry) =>
  entry.startsWith(LEFTHOOK_BACKUP),
);

if (partial.length > 0 || stashedByLefthook) {
  process.stderr.write(
    `Partially staged files${partial.length > 0 ? `: ${partial.join(", ")}` : ""}. Stage or revert each file's unstaged changes, then commit again; the hook's fixes would otherwise mix into them.\n`,
  );
  process.exitCode = 1;
}
