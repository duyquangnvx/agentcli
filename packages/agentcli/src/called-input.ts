import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import type { JobShape, ListInput, ListShape } from "./command.ts";
import { frameworkError } from "./errors.ts";
import type { Refusal, SwitchedRefusal } from "./global-flags.ts";
import { OUTPUT_DIR_ENV } from "./internal/output-file-names.ts";
import { DEFAULT_WAIT_S, MAX_WAIT_S } from "./job.ts";
import { type FieldSpec, fieldsFrom } from "./schema.ts";
import { fieldSchema } from "./shape.ts";

export type Values = Readonly<Record<string, unknown>>;

export interface InputField extends FieldSpec {
  readonly shownRequired: boolean;
  readonly owner: "author" | "framework" | "resource";
  readonly restates: FieldSpec | undefined;
}

export type Adds =
  | { readonly kind: "none" }
  | { readonly kind: "list"; readonly limit: number }
  | { readonly kind: "job" };

interface ResourceInput {
  readonly name: string;
  readonly input: z.ZodObject | undefined;
}

export interface Declaration<A extends Adds = Adds> {
  readonly own: z.ZodObject;
  readonly adds: A;
  readonly confirms: string | undefined;
  readonly savesFiles: boolean;
  readonly resources: readonly ResourceInput[];
  readonly shownRequired: ReadonlySet<string>;
  readonly examples: readonly Values[];
}

export type Files =
  | { readonly kind: "none" }
  | { readonly kind: "saves"; readonly outputDir: string | undefined }
  | { readonly kind: "exports"; readonly outputDir: string | undefined; readonly total: number };

export interface Parts {
  readonly own: Values;
  readonly resources: Values;
  readonly given: Values;
  readonly files: Files;
}

export interface ListParts extends Parts {
  readonly own: Values & ListInput;
  page(limit: number, cursor: string | undefined): Values & ListInput;
  next(cursor: string): Values;
}

export interface JobParts extends Parts {
  readonly waitS: number;
  readonly recheck: Values;
}

export type Check = <S extends z.ZodObject>(schema: S, values: Values) => z.output<S>;

export interface Confirm {
  readonly target: FieldSpec;
  take(values: Values): { readonly restated: unknown; readonly rest: Values };
  matches(restated: unknown, own: Values): boolean;
  restate(input: Values): Values;
}

export interface CalledInput<P extends Parts> {
  readonly schema: z.ZodObject;
  readonly fields: readonly InputField[];
  readonly confirm: Confirm | undefined;
  readonly flagOnly: readonly string[];
  readonly refused: readonly Refusal[];
  split(given: Values, check: Check, label: string): P;
}

export interface JobInput extends CalledInput<JobParts> {
  resumedBy(write: Values, resumed: Values): Values;
}

const LIMIT = "limit";
const CURSOR = "cursor";
const EXPORT = "export";
const OUTPUT_DIR = "outputDir";
const WAIT = "wait";
const CONFIRM = "confirm";

const EXPORT_LIMIT = 10_000;

const OUTPUT_DIR_HINT = "--output-dir names where --export writes; add --export";

const PAGE_SIZE_UNDER_EXPORT: SwitchedRefusal = {
  kind: "switched",
  flags: ["--per-page", "--page-size"],
  under: EXPORT,
  hint: (typed) =>
    `Under --${EXPORT}, --limit is the total number of items to write, and each page is the command's own size; drop ${typed}.`,
};

export const confirmForm = (target: FieldSpec): string => `--confirm <${target.flag.slice(2)}>`;

const listShape = (limit: number): ListShape => ({
  [LIMIT]: z
    .number()
    .int()
    .min(1)
    .default(limit)
    .describe(
      `The maximum number of items to return; under --${EXPORT}, the total to write, ${EXPORT_LIMIT} by default`,
    ),
  [CURSOR]: z
    .string()
    .optional()
    .describe("Where to continue, taken from a previous call's next.cursor"),
});

const exportShape = {
  [EXPORT]: z
    .boolean()
    .optional()
    .describe(
      "Write every page as JSONL into an Output File, one item per line, and print its count and file instead of the items",
    ),
};

const outputDirShape = {
  [OUTPUT_DIR]: z
    .string()
    .min(1)
    .optional()
    .describe(
      `Folder to write Output Files into; a relative one counts from the working folder. Default ${OUTPUT_DIR_ENV}, else .<bin>/output/ in the working folder`,
    ),
};

const waitShape = (): JobShape => ({
  [WAIT]: z
    .number()
    .int()
    .min(0)
    .max(MAX_WAIT_S)
    .default(DEFAULT_WAIT_S)
    .describe("Seconds to wait for the job to finish before handing back next; 0 checks once"),
});

type AddedBy = readonly [key: string, by: string];

function addedKeys({ adds, confirms, savesFiles }: Declaration): AddedBy[] {
  if (adds.kind === "list") {
    return [LIMIT, CURSOR, EXPORT, OUTPUT_DIR].map((key) => [key, "list"] as const);
  }
  return [
    ...(adds.kind === "job" ? [[WAIT, "job"] as const] : []),
    ...(confirms === undefined ? [] : [[CONFIRM, "destructive"] as const]),
    ...(savesFiles ? [[OUTPUT_DIR, "savesFiles"] as const] : []),
  ];
}

const strayOutputDir = (input: Values, savesFiles: boolean): boolean =>
  !savesFiles && input[OUTPUT_DIR] !== undefined && input[EXPORT] !== true;

function resourceOwners(resources: readonly ResourceInput[]): Map<string, string[]> {
  const owners = new Map<string, string[]>();
  for (const { input, name } of resources) {
    for (const key of Object.keys(input?.shape ?? {})) {
      owners.set(key, [...(owners.get(key) ?? []), `resource "${name}"`]);
    }
  }
  return owners;
}

export function inputIssues(declared: Declaration): string[] {
  const { own, adds, savesFiles, examples } = declared;
  const added = addedKeys(declared);
  const taken = (key: string): boolean =>
    Object.hasOwn(own.shape, key) || added.some(([each]) => each === key);
  return [
    ...added
      .filter(([key]) => Object.hasOwn(own.shape, key))
      .map(([key, by]) => `Input field "${key}" is added by ${by}; remove it from input.`),
    ...(adds.kind === "list" && examples.some((input) => strayOutputDir(input, savesFiles))
      ? [`An example gives outputDir without export: ${OUTPUT_DIR_HINT}.`]
      : []),
    ...[...resourceOwners(declared.resources)].flatMap(([key, by]) => {
      if (by.length > 1) {
        return [`Input field "${key}" is added by both ${by.join(" and ")}; rename one.`];
      }
      return taken(key)
        ? [`Input field "${key}" is added by ${by.join("")}; remove it from input.`]
        : [];
    }),
  ];
}

const pick = (values: Values, keys: ReadonlySet<string>): Values =>
  Object.fromEntries(Object.entries(values).filter(([key]) => keys.has(key)));

const withoutKey = (values: Values, key: string): Values =>
  Object.fromEntries(Object.entries(values).filter(([each]) => each !== key));

const outputDirOf = (values: Values): string | undefined => {
  const dir = values[OUTPUT_DIR];
  return typeof dir === "string" ? dir : undefined;
};

function confirmOf(
  own: z.ZodObject,
  key: string,
): { readonly confirm: Confirm; readonly shape: z.ZodRawShape } {
  const schema = fieldSchema(own, key);
  const target = fieldsFrom(own).find((field) => field.key === key);
  if (!schema || !target) throw new Error(`Target "${key}" was compiled without its input field.`);
  return {
    confirm: {
      target,
      take: ({ [CONFIRM]: restated, ...rest }) => ({ restated, rest }),
      restate: (input) => ({ ...input, [CONFIRM]: input[key] }),
      matches: (restated, input) => {
        const parsed = schema.safeParse(restated);
        return parsed.success && isDeepStrictEqual(parsed.data, input[key]);
      },
    },
    shape: {
      [CONFIRM]: schema
        .optional()
        .describe("The Target repeated, to run the command; a dry run hands back the call with it"),
    },
  };
}

interface Base {
  readonly own: ReadonlySet<string>;
  readonly resourceKeys: ReadonlySet<string>;
  readonly untypedShape: z.ZodRawShape;
  readonly checks: NonNullable<z.ZodObject["def"]["checks"]>;
  readonly catchall: z.ZodObject["def"]["catchall"];
  readonly shared: Omit<CalledInput<Parts>, "split" | "schema" | "fields">;
}

function baseOf(declared: Declaration): Base {
  const { own, confirms, resources } = declared;
  const confirmed = confirms === undefined ? undefined : confirmOf(own, confirms);
  const resourceShape: z.ZodRawShape = Object.fromEntries(
    resources.flatMap(({ input }) => Object.entries<z.ZodType>(input?.shape ?? {})),
  );
  const outputDir = declared.savesFiles && declared.adds.kind !== "list" ? outputDirShape : {};
  return {
    own: new Set(Object.keys(own.shape)),
    resourceKeys: new Set(Object.keys(resourceShape)),
    untypedShape: { ...outputDir, ...confirmed?.shape, ...resourceShape },
    checks: [
      ...(own.def.checks ?? []),
      ...resources.flatMap(({ input }) => input?.def.checks ?? []),
    ],
    catchall: own.def.catchall,
    shared: {
      confirm: confirmed?.confirm,
      flagOnly: confirmed ? [CONFIRM] : [],
      refused: declared.adds.kind === "list" ? [PAGE_SIZE_UNDER_EXPORT] : [],
    },
  };
}

const calledSchema = <T extends z.ZodRawShape>({ checks, catchall }: Base, shape: T) => {
  const schema = z.object(shape);
  return schema.clone({ ...schema.def, checks, catchall });
};

function fieldsOf(declared: Declaration, schema: z.ZodObject, base: Base): InputField[] {
  const ownerOf = (key: string): InputField["owner"] => {
    if (base.own.has(key)) return "author";
    return base.resourceKeys.has(key) ? "resource" : "framework";
  };
  return fieldsFrom(schema).map((field) => ({
    ...field,
    shownRequired: field.required || declared.shownRequired.has(field.key),
    owner: ownerOf(field.key),
    restates: field.key === CONFIRM ? base.shared.confirm?.target : undefined,
  }));
}

const filesOf = (savesFiles: boolean, outputDir: string | undefined): Files =>
  savesFiles ? { kind: "saves", outputDir } : { kind: "none" };

const plainParts = (declared: Declaration, base: Base, given: Values, parsed: Values): Parts => ({
  own: pick(parsed, base.own),
  resources: pick(parsed, base.resourceKeys),
  given,
  files: filesOf(declared.savesFiles, outputDirOf(parsed)),
});

export function calledInput(declared: Declaration<{ readonly kind: "none" }>): CalledInput<Parts>;
export function calledInput(declared: Declaration<{ readonly kind: "job" }>): JobInput;
export function calledInput(
  declared: Declaration<{ readonly kind: "list"; readonly limit: number }>,
): CalledInput<ListParts>;
export function calledInput(
  declared: Declaration,
): CalledInput<Parts> | JobInput | CalledInput<ListParts> {
  switch (declared.adds.kind) {
    case "none":
      return plainInput(declared);
    case "job":
      return jobInput(declared);
    case "list":
      return listInput(declared, declared.adds.limit);
  }
}

function plainInput(declared: Declaration): CalledInput<Parts> {
  const base = baseOf(declared);
  const schema = calledSchema(base, { ...declared.own.shape, ...base.untypedShape });
  return {
    ...base.shared,
    schema,
    fields: fieldsOf(declared, schema, base),
    split: (given, check) => plainParts(declared, base, given, check(schema, given)),
  };
}

function jobInput(declared: Declaration): JobInput {
  const base = baseOf(declared);
  const schema = calledSchema(base, {
    ...declared.own.shape,
    ...waitShape(),
    ...base.untypedShape,
  });
  const carriedKeys = new Set([...base.resourceKeys, ...(declared.savesFiles ? [OUTPUT_DIR] : [])]);
  return {
    ...base.shared,
    schema,
    fields: fieldsOf(declared, schema, base),
    split: (given, check) => {
      const parsed = check(schema, given);
      return {
        ...plainParts(declared, base, given, parsed),
        waitS: parsed[WAIT],
        recheck: withoutKey(given, WAIT),
      };
    },
    resumedBy: (write, resumed) => ({ ...pick(write, carriedKeys), ...withoutKey(resumed, WAIT) }),
  };
}

function listInput(declared: Declaration, limit: number): CalledInput<ListParts> {
  const base = baseOf(declared);
  const schema = calledSchema(base, {
    ...declared.own.shape,
    ...listShape(limit),
    ...exportShape,
    ...outputDirShape,
    ...base.untypedShape,
  });
  return {
    ...base.shared,
    schema,
    fields: fieldsOf(declared, schema, base),
    split: (given, check, label) => {
      const parsed = check(schema, given);
      if (strayOutputDir(parsed, declared.savesFiles)) {
        throw frameworkError("INVALID_INPUT", `"${label}" got --output-dir without --export.`, {
          hint: OUTPUT_DIR_HINT,
          details: { flag: "--output-dir" },
        });
      }
      const own = pick(parsed, base.own);
      const page = (size: number, cursor: string | undefined): Values & ListInput => ({
        ...own,
        [LIMIT]: size,
        ...(cursor === undefined ? {} : { [CURSOR]: cursor }),
      });
      const outputDir = parsed[OUTPUT_DIR];
      return {
        own: page(parsed[LIMIT], parsed[CURSOR]),
        resources: pick(parsed, base.resourceKeys),
        given,
        files:
          parsed[EXPORT] === true
            ? {
                kind: "exports",
                outputDir,
                total: given[LIMIT] === undefined ? EXPORT_LIMIT : parsed[LIMIT],
              }
            : filesOf(declared.savesFiles, outputDir),
        page,
        next: (cursor) => ({ ...given, [CURSOR]: cursor }),
      };
    },
  };
}
