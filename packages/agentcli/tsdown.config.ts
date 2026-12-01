import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    setup: "src/setup/index.ts",
    auth: "src/auth/index.ts",
    http: "src/http/index.ts",
    testkit: "src/testkit/index.ts",
  },
  format: "esm",
  platform: "node",
  tsconfig: "tsconfig.build.json",
  dts: true,
  exports: { devExports: "source" },
});
