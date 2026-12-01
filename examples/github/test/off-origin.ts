export const OFF_ORIGIN_PATHS = [
  "//evil.example/user",
  "/\\evil.example/user",
  "/\t/evil.example/user",
  "//",
  "//[",
] as const;

export const NOT_PATHS = ["repos/octocat/hello", "https://evil.example/user"] as const;
