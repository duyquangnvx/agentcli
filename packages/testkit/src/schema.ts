import { z } from "zod";

export type PublishedErrors = Readonly<Record<string, { readonly exitCode: number }>>;

export interface PublishedCommand {
  readonly command: string;
  readonly effect: "read" | "write" | "destructive";
  readonly errors?: PublishedErrors;
  readonly examples?: readonly { readonly line: string; readonly argv: readonly string[] }[];
}

export interface CliSchema {
  readonly errors: PublishedErrors;
  readonly commands: readonly PublishedCommand[];
}

const PublishedErrors = z.record(z.string(), z.object({ exitCode: z.number() }));

const CliSchema: z.ZodType<CliSchema> = z.object({
  errors: PublishedErrors,
  commands: z.array(
    z.object({
      command: z.string(),
      effect: z.enum(["read", "write", "destructive"]),
      errors: PublishedErrors.optional(),
      examples: z.array(z.object({ line: z.string(), argv: z.array(z.string()) })).optional(),
    }),
  ),
});

/** `undefined` when the text is not one agentcli-shaped `--schema`. */
export function cliSchemaOf(text: string): CliSchema | undefined {
  const parsed = CliSchema.safeParse(parseJson(text));
  return parsed.success ? parsed.data : undefined;
}

/** `undefined` when the text is not exactly one JSON value. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
