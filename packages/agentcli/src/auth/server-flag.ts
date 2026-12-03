import { z } from "zod";

import { defineResource, type Resource } from "../index.ts";
import { agreeing, joinedNames } from "../internal/sentence.ts";
import { folded } from "./account.ts";
import { SERVER_ERRORS } from "./errors.ts";
import type { NamedServer } from "./server.ts";

const serverFlagOf = (what: string) =>
  z.object({
    server: z
      .string()
      .min(1)
      .optional()
      .describe(
        `${what} of the sign-in server the environment picks, restated to check it, never to pick it; required on a command that changes data`,
      ),
  });

const ByOrigin = serverFlagOf("The origin, such as https://id.example.com,");
const ByName = serverFlagOf(
  "The name, which the status command prints as serverName, or the origin",
);

const originOf = (url: string): string | undefined =>
  URL.canParse(url) ? new URL(url).origin : undefined;

const restates = ({ origin, name }: NamedServer, value: string): boolean =>
  originOf(value) === origin || (name !== undefined && folded(name) === folded(value));

const described = ({ origin, name }: NamedServer): string =>
  name === undefined ? origin : `${name} (${origin})`;

/**
 * The Resource that checks `--server` against the Server `server` picks from `variables` (ADR 0040): required on a `write` or `destructive` command, checked when given on a `read`.
 * `--server` matches the Server's origin, or, when `byName`, its name in any case. With no `variables`, it declares no `--server` and checks nothing.
 */
export function serverFlag(
  server: Resource<NamedServer, object, Readonly<Record<never, never>>>,
  variables: readonly string[],
  byName: boolean,
): Resource<undefined, object, Partial<typeof SERVER_ERRORS>, { server?: string | undefined }> {
  if (variables.length === 0) return defineResource({ create: (): undefined => undefined });
  const pickedBy = `${joinedNames(variables)} ${agreeing(variables, "picks", "pick")} the Server`;
  const hint = `${pickedBy}; --server only restates it. To act on another Server, set ${agreeing(variables, "it", "them")} to pick that one, then name it with --server.`;
  return defineResource({
    input: byName ? ByName : ByOrigin,
    requiredOn: { server: ["write", "destructive"] },
    uses: { server },
    errors: SERVER_ERRORS,
    create: (ctx): undefined => {
      const named = ctx.input.server;
      const picked = described(ctx.server);
      if (named === undefined) {
        if (ctx.effect === "read") return undefined;
        throw ctx.fail(
          "SERVER_REQUIRED",
          `This call changes data, so it names its Server with --server; the environment picks ${picked}.`,
          { hint },
        );
      }
      if (restates(ctx.server, named)) return undefined;
      throw ctx.fail(
        "SERVER_MISMATCH",
        `--server names ${named}, but the environment picks ${picked}.`,
        { hint },
      );
    },
  });
}
