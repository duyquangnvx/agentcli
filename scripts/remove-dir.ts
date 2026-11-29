import type { RmOptions } from "node:fs";

const REMOVE_RETRIES = 5;

export const REMOVE_DIR: RmOptions = { recursive: true, force: true, maxRetries: REMOVE_RETRIES };
