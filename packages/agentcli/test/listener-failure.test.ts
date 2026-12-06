import { expect, test } from "vitest";

import { CliError, type ErrorCodes } from "../src/index.ts";
import { frameworkDefOf, frameworkError } from "../src/internal/errors.ts";
import {
  ListenerFailed,
  type ListenerFailure,
  listenerFailures,
} from "../src/internal/listener-failure.ts";

const CODES = {
  LOGIN_BRAND_NEW: { exit: "permission", description: "A code declared after the codec." },
  LISTENER_FAILED: { exit: "failure", description: "The listener failed." },
} satisfies ErrorCodes;

const codec = listenerFailures(CODES, "LISTENER_FAILED");

const crossed = (error: unknown): CliError => {
  const sent: ListenerFailure = codec.encode(error);
  return codec.decode(ListenerFailed.parse(JSON.parse(JSON.stringify(sent))));
};

test("a code the command declares crosses the listener with its message, hint and details", () => {
  const back = crossed(
    new CliError("LOGIN_BRAND_NEW", "Refused.", {
      hint: "Ask the Operator.",
      details: { status: 403, retry: false, scope: "read" },
    }),
  );
  expect([back.code, back.message, back.hint, back.details]).toEqual([
    "LOGIN_BRAND_NEW",
    "Refused.",
    "Ask the Operator.",
    { status: 403, retry: false, scope: "read" },
  ]);
});

test("a framework code crosses the listener as the framework's", () => {
  const back = crossed(frameworkError("UNAVAILABLE", "Down."));
  expect([back.code, frameworkDefOf(back)?.exit]).toEqual(["UNAVAILABLE", "retryable"]);
});

test("a code the command does not declare comes back as the fallback, with its message", () => {
  const back = crossed(new CliError("SOMEONE_ELSES", "Odd."));
  expect([back.code, back.message]).toEqual(["LISTENER_FAILED", "Odd."]);
});

test("an error that is not a CliError comes back as the fallback naming it", () => {
  const back = crossed(new Error("socket closed"));
  expect([back.code, back.message]).toEqual([
    "LISTENER_FAILED",
    "The listener failed: socket closed",
  ]);
});

test("details JSON cannot carry as a field of their own are left behind", () => {
  const back = crossed(new CliError("LOGIN_BRAND_NEW", "No.", { details: { nested: { a: 1 } } }));
  expect(back.details).toBeUndefined();
});
