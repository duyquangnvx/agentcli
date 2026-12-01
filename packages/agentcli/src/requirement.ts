import { z } from "zod";

import { RequirementFields } from "./internal/requirement-fields.ts";
import type { Resource } from "./resource.ts";
import { toJsonSchema } from "./schema.ts";

const StatedRequirement = z.object({
  kind: z.literal("requirement"),
  resource: z.unknown(),
  value: z.unknown(),
});

const TextField = z.union([
  z.object({ type: z.literal("string") }),
  z.object({ type: z.literal("array"), items: z.object({ type: z.literal("string") }) }),
]);

const TextFields = z.object({ properties: z.record(z.string(), TextField).default({}) });

export interface NamedResource {
  readonly resource: Resource;
  readonly name: string;
}

export interface Stated {
  readonly byResource: ReadonlyMap<Resource, RequirementFields>;
  readonly fields: RequirementFields;
  readonly issues: readonly string[];
}

const schemaIssues = (resources: readonly NamedResource[]): string[] =>
  resources.flatMap(({ resource, name }) =>
    resource.requires === undefined ||
    TextFields.safeParse(toJsonSchema(resource.requires, "output")).success
      ? []
      : [`resource "${name}"'s requires has a field that is not a string or a list of strings.`],
  );

export function statedRequirements(
  stated: readonly unknown[] | undefined,
  resources: readonly NamedResource[],
): Stated {
  const byResource = new Map<Resource, RequirementFields>();
  const firstField = new Map<string, string>();
  const issues = schemaIssues(resources);
  let fields: RequirementFields = {};
  for (const [i, each] of (stated ?? []).entries()) {
    const at = `requires[${i}]`;
    const requirement = StatedRequirement.safeParse(each);
    if (!requirement.success) {
      issues.push(`${at} is not a Requirement; make it with a Resource's requiring().`);
      continue;
    }
    const used = resources.find(({ resource }) => resource === requirement.data.resource);
    if (used === undefined) {
      issues.push(
        `${at} is on a Resource the command does not use, directly or through another Resource; add it to uses, or drop the Requirement.`,
      );
      continue;
    }
    if (byResource.has(used.resource)) {
      issues.push(`${at} is a second Requirement on resource "${used.name}"; state one.`);
      continue;
    }
    const schema = used.resource.requires;
    if (schema === undefined) {
      issues.push(`${at}: resource "${used.name}" declares no requires.`);
      continue;
    }
    const result = schema.safeParse(requirement.data.value);
    if (!result.success) {
      issues.push(
        `${at} on resource "${used.name}" is refused: ${z.prettifyError(result.error).replaceAll("\n", " ")}`,
      );
      continue;
    }
    const value = RequirementFields.safeParse(result.data);
    if (!value.success) continue;
    for (const field of Object.keys(value.data)) {
      const earlier = firstField.get(field);
      if (earlier !== undefined) {
        issues.push(
          `${at}: resource "${used.name}" and resource "${earlier}" both require "${field}"; rename one of the fields.`,
        );
      }
      firstField.set(field, used.name);
    }
    byResource.set(used.resource, value.data);
    fields = { ...fields, ...value.data };
  }
  return { byResource, fields, issues };
}
