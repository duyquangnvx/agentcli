import { configDefaults, defineConfig } from "vitest/config";

const SOURCE_CONDITION = "source";

export default defineConfig({
  ssr: { resolve: { conditions: [SOURCE_CONDITION] } },
  test: {
    exclude: [...configDefaults.exclude, "externals/**"],
  },
});
