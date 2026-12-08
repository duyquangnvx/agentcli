import { z } from "zod";

import { type Command, type Context, defineCommand } from "../index.ts";
import { agreeing } from "../internal/sentence.ts";
import { LOGIN_ERRORS, type LoginErrors } from "./errors.ts";
import { loopbackCall, loopbackHost } from "./loopback-host.ts";
import { type ServerResource, type Where, whereFields, whereOf } from "./server-picked.ts";
import { deviceSignIn } from "./sign-in-device.ts";
import { type Settled, type GrantSignIn, type SignInStep, signInStore } from "./sign-in-finish.ts";
import { type LoopbackSignInCall, loopbackSignIn } from "./sign-in-loopback.ts";

interface Plan {
  readonly step: SignInStep;
}

const AccountOutput = z
  .object({
    key: z.string().describe("What --account names it by"),
    label: z.string().describe("What the provider calls it, for a person to read"),
  })
  .optional()
  .describe("The Account signed in as, on a CLI that signs in as several");

const Login = z.union([
  z.object({
    state: z.literal("pending"),
    userCode: z.string().describe("The code the Operator enters at verificationUri"),
    verificationUri: z.string().describe("Where the Operator signs in and enters userCode"),
    verificationUriComplete: z
      .string()
      .optional()
      .describe("verificationUri with userCode in it, when the provider sends one"),
    expiresAt: z.string().describe("When the code expires, as ISO 8601"),
    ...whereFields("The origin of the sign-in server this flow is with"),
    hint: z
      .string()
      .describe("How to run the next call: in the same environment, so it polls the same server"),
  }),
  z.object({
    state: z.literal("pending"),
    authorizationUrl: z
      .string()
      .describe(
        "Where the Operator signs in, in a browser on the machine running the CLI, which the provider redirects back to",
      ),
    expiresAt: z.string().describe("When the sign-in expires, as ISO 8601"),
    ...whereFields("The origin of the sign-in server this flow is with"),
    hint: z
      .string()
      .describe(
        "How to run the next call: in the same environment, so it waits on the same server",
      ),
  }),
  z.object({
    state: z.literal("signed-in"),
    ...whereFields("The origin of the sign-in server signed in to"),
    account: AccountOutput,
  }),
]);
type Login = z.input<typeof Login>;

const outputOf = (settled: Settled, where: Where, hint: string): Login => {
  if (settled.kind === "pending") return { state: "pending", ...settled.prompt, ...where, hint };
  const { account } = settled;
  return account === undefined
    ? { state: "signed-in", ...where }
    : { state: "signed-in", ...where, account };
};

export interface LoginOptions<F, T> {
  readonly server: ServerResource<F, T>;
  readonly serverVariables: readonly string[];
  /** Named in the hint of a store that cannot be read. */
  readonly logout: Command;
}

export function loginCommand<F, T>({
  server,
  serverVariables,
  logout,
}: LoginOptions<F, T>): Command {
  const sameEnvironment =
    serverVariables.length === 0
      ? "Run next in the same environment as this call."
      : `Run next in the same environment as this call, with ${serverVariables.join(", ")} unchanged, so it polls this server; set ${agreeing(serverVariables, "it", "them")} for the whole session rather than per command.`;

  const adapterFor = (
    ctx: LoopbackSignInCall<F, T> & Pick<Context<LoginErrors>, "commandLine">,
  ): GrantSignIn => {
    const store = signInStore(ctx, (key) =>
      ctx.commandLine(logout, key === undefined ? {} : { account: key }),
    );
    const { grant } = ctx.server;
    return grant.kind === "loopback"
      ? loopbackSignIn(ctx, grant, store)
      : deviceSignIn(ctx, grant, store);
  };

  return defineCommand({
    summary: "Sign in at the provider, in a browser or with a code.",
    description:
      "Sign in at the provider: the first call returns where the Operator signs in, a code to enter or a URL to open in a browser, and the call its next names waits for them to finish.",
    effect: "write",
    input: z.object({}),
    output: Login,
    uses: { server, loopback: loopbackHost, loopbackCall },
    errors: LOGIN_ERRORS,
    plan: async (_input, ctx): Promise<Plan> => ({ step: await adapterFor(ctx).planned() }),
    apply: async ({ step }, ctx) => {
      const settled = await adapterFor(ctx).settle(step);
      const output = outputOf(settled, whereOf(ctx.server), sameEnvironment);
      return settled.kind === "pending" ? ctx.again(output) : output;
    },
  });
}
