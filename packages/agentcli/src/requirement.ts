import { z } from "zod";

import type { CompiledResource, Shown } from "./compile.ts";
import type { Requirement, Resource } from "./resource.ts";

const isShownValue = (value: unknown): value is string | readonly string[] =>
  typeof value === "string" ||
  (Array.isArray(value) && value.every((each) => typeof each === "string"));

const isShown = (value: unknown): value is Shown =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every(isShownValue);

const isRequirement = (value: unknown): value is Requirement =>
  typeof value === "object" &&
  value !== null &&
  Reflect.get(value, "kind") === "requirement" &&
  typeof Reflect.get(value, "resource") === "object";

export interface Required {
  readonly resources: readonly CompiledResource[];
  readonly requires: Shown;
  readonly issues: readonly string[];
}

/** Each resource with the Requirement the command states on it, parsed, and the fields of all of them joined. */
export function requiredOf(
  stated: readonly unknown[] | undefined,
  resources: readonly CompiledResource[],
): Required {
  const parsed = new Map<Resource, Shown>();
  const firstField = new Map<string, string>();
  const issues: string[] = [];
  let requires: Shown = {};
  for (const [i, requirement] of (stated ?? []).entries()) {
    const at = `requires[${i}]`;
    if (!isRequirement(requirement)) {
      issues.push(`${at} is not a Requirement; make it with a Resource's requiring().`);
      continue;
    }
    const used = resources.find(({ resource }) => resource === requirement.resource);
    if (used === undefined) {
      issues.push(
        `${at} is on a Resource the command does not use, directly or through another Resource; add it to uses, or drop the Requirement.`,
      );
      continue;
    }
    if (parsed.has(used.resource)) {
      issues.push(`${at} is a second Requirement on resource "${used.name}"; state one.`);
      continue;
    }
    const schema = used.resource.requires;
    if (schema === undefined) {
      issues.push(`${at}: resource "${used.name}" declares no requires.`);
      continue;
    }
    const result = schema.safeParse(requirement.value);
    if (!result.success) {
      issues.push(
        `${at} on resource "${used.name}" is refused: ${z.prettifyError(result.error).replaceAll("\n", " ")}`,
      );
      continue;
    }
    if (!isShown(result.data)) {
      issues.push(
        `${at}: resource "${used.name}"'s requires has a field that is not a string or a list of strings.`,
      );
      continue;
    }
    for (const field of Object.keys(result.data)) {
      const earlier = firstField.get(field);
      if (earlier !== undefined) {
        issues.push(
          `${at}: resource "${used.name}" and resource "${earlier}" both require "${field}"; rename one of the fields.`,
        );
      }
      firstField.set(field, used.name);
    }
    parsed.set(used.resource, result.data);
    requires = { ...requires, ...result.data };
  }
  return {
    resources: resources.map((compiled) => ({
      ...compiled,
      requires: parsed.get(compiled.resource),
    })),
    requires,
    issues,
  };
}
