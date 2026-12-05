import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

interface HomeEnv {
  readonly HOME?: string | undefined;
}

const fromWorkingFolder = (home: string, cwd: string): string =>
  isAbsolute(home) ? home : resolve(cwd, home);

export const homeFolder = (env: HomeEnv, cwd: string = process.cwd()): string | undefined =>
  env.HOME ? fromWorkingFolder(env.HOME, cwd) : undefined;

export const withAbsoluteHome = <E extends HomeEnv>(env: E, cwd: string): E =>
  env.HOME ? { ...env, HOME: fromWorkingFolder(env.HOME, cwd) } : env;

export const withUserHome = <E extends HomeEnv>(env: E, cwd: string): E => ({
  ...env,
  HOME: fromWorkingFolder(env.HOME || homedir(), cwd),
});
