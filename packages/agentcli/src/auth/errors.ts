export const AUTH_ERRORS = {
  AUTH_REQUIRED: {
    exit: "permission",
    description:
      "No token: the Operator is not signed in, or the API rejected the token twice; the hint is the call that signs in.",
  },
  SCOPE_NOT_GRANTED: {
    exit: "permission",
    description:
      "The stored sign-in was not granted a scope the command needs, so the call was not sent; details.needed lists what the command needs, details.missing what the sign-in lacks and details.granted what it holds, and the hint is how to sign in with them.",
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
      "The token store cannot be used on this machine: the OS credential store that keeps the refresh token could not be reached or refused it, such as a locked keychain or no Secret Service, or the store folder could not be created, such as when XDG_CONFIG_HOME is a file; the message names which, with the reason, and the hint names AGENTCLI_TOKEN_STORE=file for the credential store, or the folder and XDG_CONFIG_HOME.",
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
      "The call names no Account with --account, by its key or its label, and must: it changes an Account's data, it is logout, or it reads while several Accounts are signed in; the message and details.accounts name those signed in.",
  },
  ACCOUNT_AMBIGUOUS: {
    exit: "usage",
    description:
      "--account names several signed-in Accounts, by their labels or as one's key and another's label; the message lists them as key (label), as details.accounts does, so name the Account by its key.",
  },
  ACCOUNT_NOT_FOUND: {
    exit: "usage",
    description:
      "--account names none of the Accounts signed in, by its key or its label; details.accounts lists those signed in, so name one of them, or run login to sign in another.",
  },
  ACCOUNT_WITH_TOKEN: {
    exit: "usage",
    description:
      "--account was given while the token variable is set: that token decides the Account, so drop --account or unset the variable.",
  },
} as const;

/** The codes `auth` and `status` add on a CLI whose `oauth({ env })` declares a variable. */
export const SERVER_ERRORS = {
  SERVER_REQUIRED: {
    exit: "usage",
    description:
      "The call changes data and names no Server with --server; the message names the Server the environment picks by its origin, and its name when the CLI gives one, and the hint the variables that pick it, so check it is the one meant before naming it.",
  },
  SERVER_MISMATCH: {
    exit: "usage",
    description:
      "--server names another Server than the one the environment picks, which the message names by its origin, and its name when the CLI gives one; --server never picks, so set the variables the hint names to pick the Server meant.",
  },
} as const;

const LOGIN_ONLY_ERRORS = {
  LOGIN_DENIED: {
    exit: "failure",
    description:
      "The Operator denied the sign-in at the provider; tell them, and run login again only if they ask.",
  },
  LOGIN_CANCELLED: {
    exit: "failure",
    description:
      "The pending sign-in this call polled was cleared, as by a logout, or replaced by another login's, so nothing was stored; run login again only if the Operator wants to sign in.",
  },
  AUTH_TIMEOUT: {
    exit: "failure",
    description:
      "The browser sign-in was not finished before its flow expired, or its redirect never reached the listener on the machine running the CLI; run login again, and open its URL in a browser on that machine.",
  },
  LOGIN_LISTENER_FAILED: {
    exit: "failure",
    description:
      "The listener that waits for the browser's redirect on 127.0.0.1 could not start, as when the CLI runs through cli.run rather than main(), or stopped without an outcome; the message says why, and the next login starts a new one.",
  },
} as const;

export type LoginErrors = Pick<
  AuthErrors,
  | "TOKEN_STORE_UNREADABLE"
  | "TOKEN_STORE_BUSY"
  | "TOKEN_STORE_UNAVAILABLE"
  | "AUTH_PROVIDER_INVALID"
> &
  typeof LOGIN_ONLY_ERRORS;

/** The codes `login` declares: those of the token store and the provider it shares with `auth`, and its own; a listener's failure crosses back as any of them. */
export const LOGIN_ERRORS: LoginErrors = {
  TOKEN_STORE_UNREADABLE: AUTH_ERRORS.TOKEN_STORE_UNREADABLE,
  TOKEN_STORE_BUSY: AUTH_ERRORS.TOKEN_STORE_BUSY,
  TOKEN_STORE_UNAVAILABLE: AUTH_ERRORS.TOKEN_STORE_UNAVAILABLE,
  AUTH_PROVIDER_INVALID: AUTH_ERRORS.AUTH_PROVIDER_INVALID,
  ...LOGIN_ONLY_ERRORS,
};

export const PROVIDER_INVALID = "The sign-in provider gave an answer that cannot be used.";
export const PROVIDER_UNAVAILABLE =
  "The sign-in provider turned the request away for now, such as for a rate limit.";
