import { readFileSync } from "node:fs";
import { join, posix } from "node:path";

import { z } from "zod";

import { errnoOf } from "./guards.ts";
import { parseJson } from "./json.ts";

export type Skills =
  | { readonly kind: "declared"; readonly paths: readonly string[] }
  | { readonly kind: "invalid"; readonly issues: readonly string[] };

export interface Manifest {
  readonly path: string;
  readonly name: string | null;
  readonly version: string;
  readonly files: readonly string[] | null;
  readonly bin: ReadonlyMap<string, string>;
  readonly registry: string | null;
  readonly docs: string | null;
  readonly changelog: string | null;
  readonly skills: Skills;
}

export type ManifestRead =
  | { readonly kind: "read"; readonly manifest: Manifest }
  | { readonly kind: "invalid"; readonly issues: readonly string[] };

export const DOCS_ENTRY = "README.md";

export const normalizePackagePath = (path: string): string =>
  posix.normalize(path).replace(/\/$/, "");

const GLOB = /[*?[\]{}!]/;

/** npm ships a path when a `files` entry is it or a folder above it, or when there is no `files` field; a glob counts as covering it, unmatched. */
export function isShipped(path: string, files: readonly string[] | null): boolean {
  if (files === null) return true;
  const shipped = normalizePackagePath(path);
  return files.some((entry) => {
    if (GLOB.test(entry)) return true;
    const folder = normalizePackagePath(entry);
    return shipped === folder || shipped.startsWith(`${folder}/`);
  });
}

const SkillPaths = z.array(z.string().min(1)).optional();

const issueLine = (issue: z.core.$ZodIssue, under: readonly PropertyKey[] = []): string => {
  const path = [...under, ...issue.path];
  return `${path.length ? `${path.map(String).join(".")}: ` : ""}${issue.message}`;
};

const Agentcli = z.object({
  docs: z.string().min(1).optional(),
  changelog: z.string().min(1).optional(),
  skills: z.unknown().optional(),
});

/** The Skills an `agentcli` field declares, or every issue with the field, its docs and changelog included. */
export function skillsIn(agentcli: unknown): Skills {
  const field = Agentcli.optional().safeParse(agentcli);
  if (!field.success) {
    return { kind: "invalid", issues: field.error.issues.map((i) => issueLine(i, ["agentcli"])) };
  }
  const parsed = SkillPaths.safeParse(field.data?.skills);
  return parsed.success
    ? { kind: "declared", paths: parsed.data ?? [] }
    : {
        kind: "invalid",
        issues: parsed.error.issues.map((i) => issueLine(i, ["agentcli", "skills"])),
      };
}

const Fields = z.object({
  name: z.string().min(1).optional(),
  version: z.string().min(1),
  files: z.array(z.string()).optional(),
  bin: z.union([z.string().min(1), z.record(z.string(), z.string().min(1))]).optional(),
  publishConfig: z.object({ registry: z.string().min(1).optional() }).optional(),
  agentcli: Agentcli.optional(),
});

export const unscoped = (name: string): string => name.replace(/^@[^/]+\//, "");

export function readManifest(packageDir: string): ManifestRead {
  const path = join(packageDir, "package.json");
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (errnoOf(error) !== "ENOENT") throw error;
    return { kind: "invalid", issues: [`Cannot read ${path}: it does not exist.`] };
  }
  const json = parseJson(text);
  if (json.kind === "not-json") {
    return { kind: "invalid", issues: [`${path} is not JSON: ${json.error.message}`] };
  }
  const parsed = Fields.safeParse(json.value);
  if (!parsed.success) {
    return {
      kind: "invalid",
      issues: parsed.error.issues.map((issue) => `${path}: ${issueLine(issue)}`),
    };
  }
  const { name, version, files, bin, publishConfig, agentcli } = parsed.data;
  if (typeof bin === "string" && name === undefined) {
    return {
      kind: "invalid",
      issues: [
        `${path}: a "bin" given as a path is named after the package, so the package needs a "name".`,
      ],
    };
  }
  const skills = skillsIn(agentcli);
  return {
    kind: "read",
    manifest: {
      path,
      name: name ?? null,
      version,
      files: files ?? null,
      bin: new Map(
        typeof bin === "string" && name !== undefined
          ? [[unscoped(name), bin]]
          : Object.entries(bin ?? {}),
      ),
      registry: publishConfig?.registry ?? null,
      docs: agentcli?.docs ?? null,
      changelog: agentcli?.changelog ?? null,
      skills:
        skills.kind === "invalid"
          ? { kind: "invalid", issues: skills.issues.map((issue) => `${path}: ${issue}`) }
          : skills,
    },
  };
}
