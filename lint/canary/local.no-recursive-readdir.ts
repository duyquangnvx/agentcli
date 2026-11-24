import { readdirSync } from "node:fs";
export const names = (dir: string): readonly string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" });
