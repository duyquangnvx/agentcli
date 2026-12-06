import { type Account, AccountSchema } from "./account.ts";
import type { ProviderCall, TokenSet } from "./grant.ts";

export type Identify = (token: string, call: ProviderCall) => Promise<Account>;

export const STORING_OUTLIVES_CANCEL: AbortSignal = new AbortController().signal;

export const identified = async <T>(
  identify: Identify,
  set: TokenSet<T>,
  call: ProviderCall,
): Promise<Account> => {
  const parsed = AccountSchema.safeParse(await identify(set.accessToken, call));
  if (!parsed.success) throw call.invalid();
  return parsed.data;
};
