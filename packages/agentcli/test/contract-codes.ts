import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export const CONTRACT = fileURLToPath(new URL("../docs/reference/contract.md", import.meta.url));

export type Declared = ReadonlyMap<string, ReadonlyMap<string, number>>;

const ROW = /^\| `([A-Z][A-Z0-9_]*)` \| (\d) \| (.+) \|$/;
const NAMED = /`([a-z][a-z-]*)`/g;
const FRAMEWORK = "framework";

const declarersOf = (cell: string): string[] => [
  ...(cell.includes(FRAMEWORK) ? [FRAMEWORK] : []),
  ...[...cell.matchAll(NAMED)].map((match) => match[1] ?? ""),
];

export interface CodeRow {
  readonly declarer: string;
  readonly code: string;
  readonly exit: number;
}

/** The contract's code table: each row is `` | `CODE` | exit | declarers | ``, the framework or `` `name` `` for a command or Resource. */
export async function contractRows(): Promise<CodeRow[]> {
  return (await readFile(CONTRACT, "utf8")).split("\n").flatMap((line) => {
    const match = ROW.exec(line);
    if (!match) return [];
    const [, code = "", exit = "", cell = ""] = match;
    return declarersOf(cell).map((declarer) => ({ declarer, code, exit: Number(exit) }));
  });
}

export async function contractCodes(): Promise<Declared> {
  const rows = await contractRows();
  const declarers = [...new Set(rows.map((row) => row.declarer))];
  return new Map(
    declarers.map((declarer) => [
      declarer,
      new Map(rows.filter((row) => row.declarer === declarer).map((row) => [row.code, row.exit])),
    ]),
  );
}

export const codesOf = (
  errors: Readonly<Record<string, { readonly exitCode: number }>> | undefined,
): ReadonlyMap<string, number> =>
  new Map(Object.entries(errors ?? {}).map(([code, { exitCode }]) => [code, exitCode]));

export async function contractGlobalFlags(): Promise<string[]> {
  const contract = await readFile(CONTRACT, "utf8");
  const section = contract.split("\n## ").find((part) => part.startsWith("The Command Line")) ?? "";
  const bullet =
    section.split("\n").find((line) => line.startsWith("- The global flags are")) ?? "";
  return [...bullet.matchAll(/`(--[a-z-]+)`/g)].map((match) => match[1] ?? "");
}
