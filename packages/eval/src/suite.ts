import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, posix, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";

export interface Verdict {
  readonly passed: boolean;
  /** Why the run failed, shown in the report. */
  readonly reason?: string;
}

/** A folder of the run's own, outside the Agent's working directory, where a task keeps the state it scores. */
export interface RunState {
  readonly dir: string;
}

export interface Finished extends RunState {
  /** The Agent's last `ANSWER:` line, without the prefix; null when it gave none. */
  readonly answer: string | null;
}

/** One Bash command the Agent ran, and whether it succeeded: null when no result came. */
export interface ShellCall {
  readonly command: string;
  readonly ran: boolean | null;
}

/** What a run records from its Bash calls beside its score, never scored; null when it has nothing to say. */
export interface Observation {
  readonly label: string;
  readonly observe: (calls: readonly ShellCall[]) => boolean | null;
}

export interface Task {
  readonly id: number;
  readonly prompt: string;
  /** Prepares `dir` before the Agent starts and returns the variables the run's environment gets besides PATH and HOME. */
  readonly setup: (run: RunState) => Promise<Readonly<Record<string, string>>>;
  readonly score: (run: Finished) => Promise<Verdict>;
  readonly observation?: Observation;
}

/** A CLI's own Eval Tasks: what a `--suite` module exports as its default. */
export interface Suite {
  /** The CLI's package folder, absolute: its `package.json` names the CLI in `bin` and its Skills in `agentcli.skills`. */
  readonly packageDir: string;
  readonly tasks: readonly Task[];
}

export interface LoadedSuite extends CliManifest {
  readonly path: string;
  readonly packageDir: string;
  readonly tasks: readonly Task[];
}

const isFunction = (value: unknown): boolean => typeof value === "function";

const TaskSchema = z.object({
  id: z.number().int().positive(),
  prompt: z.string().min(1),
  setup: z.custom<Task["setup"]>(isFunction, "must be a function"),
  score: z.custom<Task["score"]>(isFunction, "must be a function"),
  observation: z
    .object({
      label: z.string().min(1),
      observe: z.custom<Observation["observe"]>(isFunction, "must be a function"),
    })
    .optional(),
});

const SuiteModule = z.object({
  default: z.object({
    packageDir: z.string().refine(isAbsolute, "must be an absolute path"),
    tasks: z
      .array(TaskSchema)
      .min(1)
      .refine((tasks) => new Set(tasks.map((t) => t.id)).size === tasks.length, "repeat an id"),
  }),
});

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const SKILL_FILE = "SKILL.md";

/** What a declared Skill's `SKILL.md` is, in the checkout or in a ref's tree. */
export type SkillFileKind = "file" | "link" | "other" | "missing";

/** Why a declared Skill is broken, or null when its `SKILL.md` is a regular file; a link fails as setup's check does, since npm does not pack it. */
export function skillFileProblem(skill: string, kind: SkillFileKind): string | null {
  if (kind === "file") return null;
  if (kind === "link")
    return `its Skill ${skill}'s ${SKILL_FILE} is a link, which npm does not pack`;
  if (kind === "other") return `its Skill ${skill}'s ${SKILL_FILE} is not a regular file`;
  return `its Skill ${skill} has no ${SKILL_FILE}`;
}

/** A path inside the package: relative, with no `..` step leading out of it. */
const insidePath = z
  .string()
  .min(1)
  .refine(
    (path) =>
      !path.includes("\\") &&
      !path.includes("\0") &&
      !posix.isAbsolute(path) &&
      posix.normalize(path) !== ".." &&
      !posix.normalize(path).startsWith("../"),
    { error: (issue) => `${String(issue.input)} must be a path inside the package` },
  )
  .transform((path) => posix.normalize(path));

const sharedName = (skills: readonly string[]): string | undefined => {
  const names = skills.map((skill) => posix.basename(skill));
  return names.find((name, i) => names.indexOf(name) !== i);
};

const Manifest = z.object({
  bin: z
    .record(z.string(), insidePath)
    .refine((bin) => Object.keys(bin).length === 1, "must name exactly one command")
    .refine(
      (bin) => Object.keys(bin).every((name) => SAFE_NAME.test(name)),
      "its command must be a plain name of letters, digits, '.', '_' and '-'",
    ),
  agentcli: z
    .object({
      skills: z
        .array(insidePath)
        .refine((skills) => sharedName(skills) === undefined, {
          error: (issue) =>
            `two Skills share the folder name ${sharedName(issue.input as readonly string[])}`,
        })
        .optional(),
    })
    .optional(),
});

/** What a CLI's `package.json` says the eval needs: its command, its entry point and its Skill folders, both relative to the package. */
export interface CliManifest {
  readonly cli: string;
  readonly entry: string;
  readonly skills: readonly string[];
}

export type ManifestRead =
  | { readonly kind: "ok"; readonly manifest: CliManifest }
  | { readonly kind: "invalid"; readonly problem: string };

/** Reads a CLI's parsed `package.json`, checking its shape but not the files it names. */
export function manifestOf(json: unknown): ManifestRead {
  const declared = Manifest.safeParse(json);
  if (!declared.success) return { kind: "invalid", problem: z.prettifyError(declared.error) };
  const [[cli, entry] = ["", ""]] = Object.entries(declared.data.bin);
  return { kind: "ok", manifest: { cli, entry, skills: declared.data.agentcli?.skills ?? [] } };
}

const MISSING = new Set(["ENOENT", "ENOTDIR", "ELOOP"]);

const realOrNull = (path: string): Promise<string | null> =>
  realpath(path).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && MISSING.has(String(error.code))) return null;
    throw error;
  });

const isRegularFile = (path: string): Promise<boolean> =>
  stat(path).then(
    (s) => s.isFile(),
    () => false,
  );

async function skillFileKind(path: string): Promise<SkillFileKind> {
  const found = await lstat(path).catch(() => null);
  if (found === null) return "missing";
  if (found.isSymbolicLink()) return "link";
  return found.isFile() ? "file" : "other";
}

/** Why the files `manifest` names are not there in `packageDir`, or null when they are. */
async function filesProblem(packageDir: string, manifest: CliManifest): Promise<string | null> {
  const root = await realpath(packageDir);
  const entry = await realOrNull(join(root, manifest.entry));
  if (entry === null || !entry.startsWith(root + sep)) {
    return `its bin entry ${manifest.entry} is not a file inside the package`;
  }
  if (!(await isRegularFile(entry))) return `its bin entry ${manifest.entry} is not a regular file`;
  for (const skill of manifest.skills) {
    const problem = skillFileProblem(skill, await skillFileKind(join(root, skill, SKILL_FILE)));
    if (problem !== null) return problem;
  }
  return null;
}

export type SuiteLoaded =
  | { readonly kind: "ok"; readonly suite: LoadedSuite }
  | { readonly kind: "invalid"; readonly problem: string };

const invalid = (problem: string): SuiteLoaded => ({ kind: "invalid", problem });

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Imports the suite module at `path` and reads its CLI's `package.json`, checking both. */
export async function loadSuite(path: string): Promise<SuiteLoaded> {
  const absolute = resolve(path);
  let module: unknown;
  try {
    module = await import(pathToFileURL(absolute).href);
  } catch (error) {
    return invalid(`it cannot be imported: ${messageOf(error)}`);
  }
  const exported = SuiteModule.safeParse(module);
  if (!exported.success) return invalid(z.prettifyError(exported.error));
  const { packageDir, tasks } = exported.data.default;
  let json: unknown;
  try {
    json = JSON.parse(await readFile(join(packageDir, "package.json"), "utf8"));
  } catch (error) {
    return invalid(`its packageDir's package.json cannot be read: ${messageOf(error)}`);
  }
  const read = manifestOf(json);
  if (read.kind === "invalid") return invalid(`its packageDir's package.json: ${read.problem}`);
  const problem = await filesProblem(packageDir, read.manifest);
  if (problem !== null) return invalid(`its packageDir's package.json: ${problem}`);
  return {
    kind: "ok",
    suite: {
      path: absolute,
      packageDir,
      ...read.manifest,
      tasks,
    },
  };
}
