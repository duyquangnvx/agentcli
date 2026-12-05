import type { CancelledOutcome } from "./deadline.ts";
import type { Failure } from "./errors.ts";

/** The rest of a result: the call that continues it, and for a List Command the cursor it takes. */
export interface Next {
  readonly command: string;
  readonly cursor?: string;
}

/** What a dry run hands back: the call that makes the changes it printed. */
export interface DryRun {
  readonly command: string;
}

/** Why a result continues: a list with more items, a job still running, or a write still waiting. */
export interface Continued {
  readonly by: "page" | "job" | "again";
  readonly next: Next;
}

/** How a call ended; only `print` turns it into streams and an exit code. */
export type Outcome =
  | { readonly kind: "done"; readonly data: unknown; readonly continued?: Continued | undefined }
  | { readonly kind: "dryRun"; readonly changes: unknown; readonly dryRun: DryRun }
  | { readonly kind: "help"; readonly text: string }
  | { readonly kind: "failed"; readonly failure: Failure }
  | CancelledOutcome;

export type AppliedPart =
  | { readonly kind: "valid"; readonly value: unknown }
  | { readonly kind: "invalid"; readonly why: string };
