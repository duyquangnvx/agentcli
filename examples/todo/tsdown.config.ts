import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { todo: "src/todo.ts" },
  format: "esm",
  platform: "node",
});
