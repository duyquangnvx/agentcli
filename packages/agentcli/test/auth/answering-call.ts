import { CliError } from "@duyquangnvx/agentcli";
import type { ProviderCall } from "@duyquangnvx/agentcli/auth";

import { formOf, urlOf } from "../fetch-input.ts";

interface Sent {
  readonly url: string;
  readonly body: Readonly<Record<string, string>>;
}

export interface Answering {
  readonly call: ProviderCall;
  readonly sent: Sent[];
}

export const callAnswering = (status: number, body: unknown): Answering => {
  const sent: Sent[] = [];
  const call: ProviderCall = {
    fetch: async (input, init) => {
      sent.push({ url: urlOf(input), body: Object.fromEntries(formOf(init?.body)) });
      return new Response(JSON.stringify(body), { status });
    },
    invalid: (problem) =>
      new CliError("AUTH_PROVIDER_INVALID", "invalid", {
        details: problem?.error,
        hint: problem?.hint,
      }),
    unavailable: () => new CliError("UNAVAILABLE", "unavailable"),
    unreadable: () => new CliError("TOKEN_STORE_UNREADABLE", "unreadable"),
  };
  return { call, sent };
};
