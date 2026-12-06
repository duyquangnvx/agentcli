import type { UpdateCache } from "./update-check.ts";

export const SURROUNDINGS: unique symbol = Symbol("agentcli.surroundings");

export interface Relaunch {
  readonly command: string;
  readonly args: readonly string[];
}

export interface CallSurroundings {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly isTTY: boolean;
  readonly relaunch: Relaunch | undefined;
  readonly fallbackHome: string | undefined;
  readonly updateCache: UpdateCache | undefined;
}
