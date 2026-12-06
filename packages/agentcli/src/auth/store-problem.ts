import type { CliError, CliErrorOptions } from "../index.ts";
import { TOKEN_STORE_ENV, type TokenStoreKind } from "./credential-store.ts";

/** What went wrong in a store's files, before the store says which folder: the lock and file helpers throw it as a `StoreFault`. */
export type FaultKind =
  | { readonly kind: "unreadable" }
  | { readonly kind: "busy" }
  | { readonly kind: "folder-unavailable"; readonly dir: string; readonly errno: string };

export class StoreFault extends Error {
  readonly fault: FaultKind;

  constructor(fault: FaultKind, options?: ErrorOptions) {
    super(`The token store is ${fault.kind}.`, options);
    this.name = "StoreFault";
    this.fault = fault;
  }
}

/** A folder that cannot be read: one Token Set's, of an Account when `account` is set, or the server folder of a CLI with Accounts, which holds their folders. */
export type UnreadableFolder =
  | {
      readonly kind: "unreadable";
      readonly dir: string;
      readonly holds: "token-set";
      readonly account?: string | undefined;
    }
  | { readonly kind: "unreadable"; readonly dir: string; readonly holds: "accounts" };

/** A problem a Token Set store reports, as `storeError` maps it to an Error Code and hint. */
export type StoreProblem =
  | UnreadableFolder
  | { readonly kind: "busy" }
  | { readonly kind: "folder-unavailable"; readonly dir: string; readonly errno: string }
  | {
      readonly kind: "credential-store-unavailable";
      readonly store: string;
      readonly reason: string;
      readonly writesTo: TokenStoreKind;
    };

type ReadCode = "TOKEN_STORE_UNREADABLE" | "TOKEN_STORE_BUSY";
type Fail<C extends string> = (code: C, message: string, options?: CliErrorOptions) => CliError;

/**
 * The call a store reports to, which decides the hints: `logout` clears what it can read, so it names removing the rest by hand, and `login`, which signs in again, names that for a damaged server folder.
 * `logoutLine` is the Command Line of `logout`, for an Account's key when given. Only `login` and `auth` declare `TOKEN_STORE_UNAVAILABLE`.
 */
export type StoreErrors =
  | { readonly command: "logout"; readonly fail: Fail<ReadCode> }
  | {
      readonly command: "status";
      readonly fail: Fail<ReadCode>;
      readonly logoutLine: (account?: string) => string;
    }
  | {
      readonly command: "login" | "auth";
      readonly fail: Fail<ReadCode | "TOKEN_STORE_UNAVAILABLE">;
      readonly logoutLine: (account?: string) => string;
    };

const STORE_UNREADABLE =
  "The token store cannot be read: its folder or a file in it is damaged, not readable, or not a plain folder and file.";
const STORE_BUSY =
  "Another call held the token store's lock or one of its files too long, or the wait was cancelled.";

const unreadableHint = (folder: UnreadableFolder, errors: StoreErrors): string => {
  const byHand = `Remove what is not a plain file in ${folder.dir} by hand`;
  if (errors.command === "logout") return `${byHand}, then run logout again.`;
  if (folder.holds === "token-set") return `Run: ${errors.logoutLine(folder.account)}`;
  if (errors.command === "login") return `${byHand}, then run login again.`;
  return `Run logout --account with the key of the damaged Account, or remove what is not a plain file in ${folder.dir} by hand.`;
};

const unavailable = (
  problem: Extract<StoreProblem, { kind: "folder-unavailable" | "credential-store-unavailable" }>,
): { readonly message: string; readonly hint: string } => {
  if (problem.kind === "folder-unavailable") {
    return {
      message: `Could not create the token store folder ${problem.dir}: ${problem.errno}.`,
      hint: `Remove or move any file that stands in the path of ${problem.dir} and let this user write there, or set XDG_CONFIG_HOME to the absolute path of a folder this user can write to, then run the call again.`,
    };
  }
  return {
    message: `Could not use ${problem.store} for the refresh token: ${problem.reason}.`,
    hint:
      problem.writesTo === "credential-store"
        ? `Set ${TOKEN_STORE_ENV}=file to keep refresh tokens in the config folder instead, then run login again.`
        : "Run login again: it keeps the new refresh token in the config folder, without the credential store.",
  };
};

/** The `TOKEN_STORE_UNREADABLE` error for `folder`, with the hint `errors`'s call gives it. */
export const unreadableError = (
  folder: UnreadableFolder,
  errors: StoreErrors,
  cause?: unknown,
): CliError =>
  errors.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, {
    ...(cause === undefined ? {} : { cause }),
    hint: unreadableHint(folder, errors),
  });

/** The error a store's `problem` fails the call with, by the Error Code and hint `errors`'s call gives it; on a call that declares no `TOKEN_STORE_UNAVAILABLE`, an unavailable store fails with its `cause`. */
export function storeError(problem: StoreProblem, errors: StoreErrors, cause?: unknown): Error {
  const caused = cause === undefined ? {} : { cause };
  switch (problem.kind) {
    case "unreadable":
      return unreadableError(problem, errors, cause);
    case "busy":
      return errors.fail("TOKEN_STORE_BUSY", STORE_BUSY, caused);
    default: {
      const { message, hint } = unavailable(problem);
      if (errors.command === "login" || errors.command === "auth") {
        return errors.fail("TOKEN_STORE_UNAVAILABLE", message, { ...caused, hint });
      }
      return cause instanceof Error ? cause : new Error(message, caused);
    }
  }
}
