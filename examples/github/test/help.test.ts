import { expect, test } from "vitest";

import { cli } from "../src/cli.ts";

const stdoutOf = async (argv: string[], options: Parameters<typeof cli.run>[1] = {}) => {
  const r = await cli.run(argv, options);
  expect(r.exitCode).toBe(0);
  return r.stdout;
};

test("root help lists each command on one line by its Summary, grouped, and leaves the full contract to help output", async () => {
  const root = await stdoutOf([]);
  expect(root).toContain(
    [
      "auth:",
      "  login   Sign in at the provider, in a browser or with a code.",
      "  logout  Sign out and clear the stored sign-in.",
      "  status  Say whether this CLI is signed in, without calling the provider.",
      "",
      "api:",
      "  get     GET a path on GitHub's REST API, for a read no command covers.",
    ].join("\n"),
  );
  expect(root).toContain('Run "gh-agent help output" for the full contract');
  expect(root).not.toContain(
    "Send a GET to a path on GitHub's REST API and return the response body",
  );
  expect(root).not.toContain("SIGINT");
});

test("group help lists the group's commands without the output contract", async () => {
  const group = await stdoutOf(["auth", "--help"]);
  expect(group).toMatch(
    /^Usage: gh-agent auth <command> \[flags\]\n\nCommands:\n {2}login {3}Sign in/,
  );
  expect(group).not.toContain("Output:");
});

test("a command's help gives its Summary then its description, and folds the API client's codes into one line", async () => {
  const help = await stdoutOf(["api", "get", "--help"]);
  expect(help).toMatch(
    /^Usage: gh-agent api get <path> \[flags\]\n\nGET a path on GitHub's REST API, for a read no command covers\.\nSend a GET to a path on GitHub's REST API/,
  );
  expect(help).toMatch(
    /\n {2}Also: [A-Z_, ]+ \(from github\.auth\), [A-Z_, ]+ \(from github\); run "gh-agent help errors" for what they mean\.\n/,
  );
});

test("help output and help errors print the Help Topics", async () => {
  expect(await stdoutOf(["help", "output"])).toMatch(/^Output: piped or with --json/);
  const errors = await stdoutOf(["help", "errors"]);
  expect(errors).toMatch(/^Exit codes:\n {2}0 {2}ok\n/);
  expect(errors).toMatch(/\nFrom github:\n {2}[A-Z_]+ +\d {2}/);
});

test("on a TTY help wraps at the terminal's width, but for a word too long to break, and piped it keeps each row whole", async () => {
  const narrow = { isTTY: true, columns: 60, env: { NO_COLOR: "1" } };
  for (const argv of [
    [],
    ["auth"],
    ["api", "get", "--help"],
    ["help", "output"],
    ["help", "errors"],
  ]) {
    const lines = (await stdoutOf(argv, narrow)).split("\n");
    const unbroken = (line: string) => !line.trim().includes(" ");
    expect(lines.filter((line) => line.length > 60 && !unbroken(line))).toEqual([]);
  }
  expect((await stdoutOf(["help", "output"], { columns: 60 })).split("\n")).toHaveLength(1);
});
