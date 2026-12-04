import { open, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";

import { z } from "zod";

import { jsonOrUndefined } from "../internal/json.ts";
import { OUTPUT_FILE_ID } from "../internal/output-file-names.ts";
import type { Exited } from "./call.ts";
import type { Finding } from "./findings.ts";
import { childPointer, pointerText } from "./json-pointer.ts";

const OUTPUT_FILE_REF = `#/$defs/${OUTPUT_FILE_ID}`;
const DEFS_POINTER = "#/$defs/";

const PrintedFile = z.object({
  path: z.string().refine(isAbsolute),
  size: z.number().int().min(0),
  type: z.string(),
});

type JsonSchema = Readonly<Record<string, unknown>>;

interface Placed {
  readonly pointer: string;
  readonly value: unknown;
}

const isSchema = (value: unknown): value is JsonSchema =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const errnoOf = (error: unknown): string | undefined =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;

function refersToOutputFile(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(refersToOutputFile);
  if (!isSchema(value)) return false;
  return value.$ref === OUTPUT_FILE_REF || Object.values(value).some(refersToOutputFile);
}

/** Whether `output`, a command's published output schema, places an Output File anywhere. */
export const placesOutputFiles = (output: unknown): output is JsonSchema =>
  isSchema(output) && refersToOutputFile(output);

function definition(ref: string, root: JsonSchema): JsonSchema | undefined {
  if (ref === "#") return root;
  if (!ref.startsWith(DEFS_POINTER) || !isSchema(root.$defs)) return undefined;
  const name = ref.slice(DEFS_POINTER.length).replaceAll("~1", "/").replaceAll("~0", "~");
  const found = Object.hasOwn(root.$defs, name) ? root.$defs[name] : undefined;
  return isSchema(found) ? found : undefined;
}

const schemasIn = (value: unknown): JsonSchema[] =>
  Array.isArray(value) ? value.filter(isSchema) : [];

function outputFilesIn(root: JsonSchema, data: unknown): Placed[] {
  const walk = (
    node: JsonSchema,
    value: unknown,
    pointer: string,
    followed: ReadonlySet<string>,
  ): Placed[] => {
    if (value === undefined) return [];
    const ref = node.$ref;
    if (ref === OUTPUT_FILE_REF) return [{ pointer, value }];
    if (typeof ref === "string") {
      const target = definition(ref, root);
      if (target === undefined || followed.has(ref)) return [];
      return walk(target, value, pointer, new Set([...followed, ref]));
    }
    const inside = (child: unknown, item: unknown, key: string | number): Placed[] =>
      isSchema(child) ? walk(child, item, childPointer(pointer, key), new Set()) : [];
    const variants = [...schemasIn(node.anyOf), ...schemasIn(node.oneOf)].filter(
      (variant) => variant.type !== "null",
    );
    return [
      ...schemasIn(node.allOf).flatMap((part) => walk(part, value, pointer, followed)),
      ...(variants.length === 1 && variants[0] !== undefined && value !== null
        ? walk(variants[0], value, pointer, followed)
        : []),
      ...(Array.isArray(value)
        ? value.flatMap((item: unknown, i) =>
            inside(schemasIn(node.prefixItems)[i] ?? node.items, item, i),
          )
        : []),
      ...(isSchema(value)
        ? Object.entries(value).flatMap(([key, item]) =>
            inside(
              isSchema(node.properties) && Object.hasOwn(node.properties, key)
                ? node.properties[key]
                : node.additionalProperties,
              item,
              key,
            ),
          )
        : []),
    ];
  };
  return walk(root, data, "", new Set());
}

async function problemWith(path: string, size: number): Promise<string | undefined> {
  let file: Awaited<ReturnType<typeof open>>;
  try {
    if (!(await stat(path)).isFile()) return `${path} is not a file`;
    file = await open(path, "r");
  } catch (error) {
    const code = errnoOf(error);
    if (code === "ENOENT") return `no file at ${path}`;
    if (code === undefined) throw error;
    return `cannot read ${path}: ${code}`;
  }
  try {
    const held = (await file.stat()).size;
    return held === size ? undefined : `${path} holds ${held} bytes`;
  } finally {
    await file.close();
  }
}

/** The Findings of `output-file` on a call that succeeded: each Output File `output` places in its data must name a readable file of its `size`. */
export async function judgeOutputFiles(output: JsonSchema, c: Exited): Promise<Finding[]> {
  const placed = outputFilesIn(output, jsonOrUndefined(c.stdout));
  const findings = await Promise.all(
    placed.map(async ({ pointer, value }): Promise<Finding[]> => {
      const at = pointerText(pointer);
      const printed = PrintedFile.safeParse(value);
      if (!printed.success) {
        return [
          {
            check: "output-file",
            expected: `an Output File { path, size, type } with an absolute path at ${at}`,
            actual: JSON.stringify(value),
          },
        ];
      }
      const { path, size } = printed.data;
      const problem = await problemWith(path, size);
      return problem === undefined
        ? []
        : [
            {
              check: "output-file",
              expected: `the Output File at ${at} names a readable file of ${size} bytes`,
              actual: problem,
            },
          ];
    }),
  );
  return findings.flat();
}
