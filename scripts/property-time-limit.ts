import * as fc from "fast-check";

const PROPERTY_TIME_LIMIT_MS = 20_000;

fc.configureGlobal({
  interruptAfterTimeLimit: PROPERTY_TIME_LIMIT_MS,
  markInterruptAsFailure: true,
});
