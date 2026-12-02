import { z } from "zod";

import { defineResource, type Resource } from "../index.ts";
import { SERVER_ERRORS } from "./errors.ts";
import type { Server } from "./server.ts";

const ServerFlag = z.object({
  server: z
    .string()
    .min(1)
    .optional()
    .describe(
      "The origin of the sign-in server the environment picks, such as https://id.example.com, restated to check it, never to pick it; required on a command that changes data",
    ),
});

const NoFlag = z.object({});

const originOf = (url: string): string | undefined =>
  URL.canParse(url) ? new URL(url).origin : undefined;

/** `names` as a sentence lists them: `A`, `A and B`, `A, B and C`. */
export const joinedNames = (names: readonly string[]): string =>
  names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * The Resource that checks `--server` against the Server `server` picks from `variables` (ADR 0040): required on a `write` or `destructive` command, checked when given on a `read`.
 * With no `variables`, it declares no `--server` and checks nothing.
 */
export function serverFlag(
  server: Resource<Server, object, Readonly<Record<never, never>>>,
  variables: readonly string[],
): Resource<undefined, object, Partial<typeof SERVER_ERRORS>, { server?: string | undefined }> {
  const declared = variables.length > 0;
  const errors: Partial<typeof SERVER_ERRORS> = declared ? SERVER_ERRORS : {};
  const pickedBy = `${joinedNames(variables)} ${variables.length === 1 ? "picks" : "pick"} the Server`;
  return defineResource({
    input: declared ? ServerFlag : NoFlag,
    uses: { server },
    errors,
    create: (ctx): undefined => {
      if (!declared) return undefined;
      const { origin } = ctx.server;
      const named: unknown = Reflect.get(ctx.input, "server");
      const hint = `${pickedBy}; --server only restates it. To act on another Server, set ${variables.length === 1 ? "it" : "them"} to pick that one, then name it with --server.`;
      if (typeof named !== "string") {
        if (ctx.effect === "read") return undefined;
        throw ctx.fail(
          "SERVER_REQUIRED",
          `This call changes data, so it names its Server with --server; the environment picks ${origin}.`,
          { hint },
        );
      }
      if (originOf(named) === origin) return undefined;
      throw ctx.fail(
        "SERVER_MISMATCH",
        `--server names ${named}, but the environment picks ${origin}.`,
        { hint },
      );
    },
  });
}
