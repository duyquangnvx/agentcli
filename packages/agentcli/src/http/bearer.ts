import type { CliError } from "../index.ts";
import type { Credentials } from "./http-api.ts";

/** What `bearer` needs of a sign-in: the `auth` Resource from `@duyquangnvx/agentcli/auth` fits. */
export interface BearerAuth {
  token(): Promise<string>;
  rejected(token: string): Promise<CliError>;
}

const SCHEME = "Bearer ";

/** Credentials that send `auth`'s token as `Authorization: Bearer`, and fail a 401 with the error `auth` makes for that token. */
export const bearer = (auth: BearerAuth): Credentials => ({
  headers: async () => ({ authorization: `${SCHEME}${await auth.token()}` }),
  rejected: async (sent) => auth.rejected((sent.authorization ?? "").slice(SCHEME.length)),
});
