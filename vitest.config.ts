import { configDefaults, defineConfig } from "vitest/config";

const SPAWNING_TEST_TIMEOUT_MS = 30_000;

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "externals/**"],
    // Many tests spawn real processes, which take seconds when the pre-commit hook runs them beside typecheck.
    testTimeout: SPAWNING_TEST_TIMEOUT_MS,
  },
});
