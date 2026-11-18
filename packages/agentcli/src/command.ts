import type { z } from "zod";
import type { CliError, CliErrorOptions, ErrorCodes } from "./errors.ts";

type NoErrors = Readonly<Record<never, never>>;

export interface FailOptions<I extends z.ZodObject> extends CliErrorOptions {
  /** A call that helps, rendered into the hint as `Run: <command line>`. */
  readonly run?: { readonly command: Command<I>; readonly input: NoInfer<z.input<I>> };
}

export interface Context<R extends ErrorCodes = NoErrors> {
  /** Progress and diagnostics. Goes to stderr, never into the result. */
  log(message: string): void;
  /** The error to throw for a failure the command declares in `errors`; its Exit Class comes from there. */
  fail<I extends z.ZodObject>(
    code: keyof R & string,
    message: string,
    options?: FailOptions<I>,
  ): CliError;
}

export interface Example<I extends z.ZodObject> {
  readonly description?: string;
  /** Type-checked against the input schema and rendered as a Command Line. */
  readonly input: z.input<I>;
}

type Result<O extends z.ZodType> = z.input<O> | Promise<z.input<O>>;

export interface ReadDef<I extends z.ZodObject, O extends z.ZodType, R extends ErrorCodes> {
  /** One line: what the command does and when to use it. */
  readonly description: string;
  /** Every key becomes a `--kebab-case` flag. `.describe()` each field. */
  readonly input: I;
  /** When set, the result is checked against it. */
  readonly output?: O;
  /** Input keys that may also be passed positionally, in order. */
  readonly positionals?: readonly (keyof z.input<I> & string)[];
  /** The Error Codes the command fails with, each UPPER_SNAKE with its Exit Class. */
  readonly errors?: R;
  readonly examples: readonly [Example<I>, ...Example<I>[]];
  /** Text shown to a person on a TTY. Piped output is always JSON. */
  render?(data: z.output<O>): string;
  readonly effect?: "read";
  run(input: z.output<I>, ctx: Context<R>): Result<O>;
}

export type Command<
  I extends z.ZodObject = z.ZodObject,
  O extends z.ZodType = z.ZodType,
  R extends ErrorCodes = ErrorCodes,
> = ReadDef<I, O, R> & { readonly kind: "command" };

/** Nested object of commands. Keys are the command names: `{ issue: { list } }` → `mycli issue list`. */
export interface CommandTree {
  readonly [name: string]: Command | CommandTree;
}

export function defineCommand<
  I extends z.ZodObject,
  O extends z.ZodType = z.ZodUnknown,
  R extends ErrorCodes = NoErrors,
>(def: ReadDef<I, O, R>): Command<I, O, R> {
  return { ...def, kind: "command" };
}

export function isCommand(node: Command | CommandTree): node is Command {
  return node.kind === "command";
}
