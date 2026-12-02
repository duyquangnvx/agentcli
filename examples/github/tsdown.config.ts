import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { "gh-agent": "src/gh-agent.ts" },
  format: "esm",
  platform: "node",
});
