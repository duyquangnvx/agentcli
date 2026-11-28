export const AUTH_ERRORS = {
  AUTH_REQUIRED: {
    exit: "permission",
    description:
      "No token: the Operator is not signed in, or the API rejected the token twice; the hint is the call that signs in.",
  },
  TOKEN_REJECTED: {
    exit: "retryable",
    description:
      "The API rejected the access token and a fresh one is stored; re-running the same call is safe.",
  },
  TOKEN_STORE_UNREADABLE: {
    exit: "failure",
    description:
      "A file in the CLI's token store cannot be read or is damaged; the hint is the call that clears it.",
  },
  TOKEN_STORE_BUSY: {
    exit: "retryable",
    description:
      "Another call held the token store's lock past the wait, kept replacing or holding a store file it read, or the wait was cancelled; re-running the same call is safe.",
  },
  TOKEN_STORE_UNAVAILABLE: {
    exit: "failure",
    description:
      "The OS credential store that keeps the refresh token could not be reached, or refused it, such as a locked keychain or no Secret Service; the message names it, and the hint names AGENTCLI_TOKEN_STORE=file.",
  },
  AUTH_PROVIDER_INVALID: {
    exit: "failure",
    description:
      "The sign-in provider gave an answer that cannot be used; details.error holds its OAuth error code when it sent one, beside any of the provider's identifiers the Device Grant adds.",
  },
} as const;

export type AuthErrors = typeof AUTH_ERRORS;

/** The codes `auth` adds on a CLI that signs in as several Accounts. */
export const ACCOUNT_ERRORS = {
  ACCOUNT_REQUIRED: {
    exit: "usage",
    description:
      "The call names no Account with --account, and must: it changes an Account's data, it is logout, or it reads while several Accounts are signed in; the message names those signed in.",
  },
  ACCOUNT_WITH_TOKEN: {
    exit: "usage",
    description:
      "--account was given while the token variable is set: that token decides the Account, so drop --account or unset the variable.",
  },
} as const;

export const LOGIN_DENIED = {
  exit: "failure",
  description:
    "The Operator denied the sign-in at the provider; tell them, and run login again only if they ask.",
} as const;

export const LOGIN_CANCELLED = {
  exit: "failure",
  description:
    "The pending sign-in this call polled was cleared, as by a logout, or replaced by another login's, so nothing was stored; run login again only if the Operator wants to sign in.",
} as const;

export const STORE_BUSY =
  "Another call held the token store's lock or one of its files too long, or the wait was cancelled.";
export const PROVIDER_INVALID = "The sign-in provider gave an answer that cannot be used.";
export const PROVIDER_UNAVAILABLE =
  "The sign-in provider turned the request away for now, such as for a rate limit.";
