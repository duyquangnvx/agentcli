import { z } from "zod";

import { defineResource, type Resource } from "../index.ts";
import { folded } from "./account.ts";
import { SERVER_ERRORS } from "./errors.ts";
import type { PickedServer } from "./server.ts";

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
const ByName = serverFlagOf("The name, such as prod, or the origin");

const NoFlag = z.object({});

type NamedServer = Pick<PickedServer<unknown, unknown>, "origin" | "name">;

const originOf = (url: string): string | undefined =>
  URL.canParse(url) ? new URL(url).origin : undefined;

const restates = ({ origin, name }: NamedServer, value: string): boolean =>
  originOf(value) === origin || (name !== undefined && folded(name) === folded(value));

const described = ({ origin, name }: NamedServer): string =>
  name === undefined ? origin : `${name} (${origin})`;

/** `names` as a sentence lists them: `A`, `A and B`, `A, B and C`. */
export const joinedNames = (names: readonly string[]): string =>
  names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * The Resource that checks `--server` against the Server `server` picks from `variables` (ADR 0040): required on a `write` or `destructive` command, checked when given on a `read`.
 * `--server` matches the Server's origin, or, when `byName`, its name in any case. With no `variables`, it declares no `--server` and checks nothing.
 */
export function serverFlag(
  server: Resource<NamedServer, object, Readonly<Record<never, never>>>,
  variables: readonly string[],
  byName: boolean,
): Resource<undefined, object, Partial<typeof SERVER_ERRORS>, { server?: string | undefined }> {
  const declared = variables.length > 0;
  const errors: Partial<typeof SERVER_ERRORS> = declared ? SERVER_ERRORS : {};
  const pickedBy = `${joinedNames(variables)} ${variables.length === 1 ? "picks" : "pick"} the Server`;
  const flag = byName ? ByName : ByOrigin;
  return defineResource({
    input: declared ? flag : NoFlag,
    uses: { server },
    errors,
    create: (ctx): undefined => {
      if (!declared) return undefined;
      const picked = described(ctx.server);
      const named: unknown = Reflect.get(ctx.input, "server");
      const hint = `${pickedBy}; --server only restates it. To act on another Server, set ${variables.length === 1 ? "it" : "them"} to pick that one, then name it with --server.`;
      if (typeof named !== "string") {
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
