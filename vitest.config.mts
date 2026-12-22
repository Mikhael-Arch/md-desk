import { defineConfig } from "vitest/config";
import path from "node:path";

const root = import.meta.dirname;

export default defineConfig({
  resolve: {
    alias: {
      "@": root,
      "server-only": path.resolve(root, "tests/support/empty.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.ts"],
    globalSetup: ["tests/support/global-setup.mts"],
    setupFiles: ["tests/support/setup.ts"],
    fileParallelism: false, // the test files share one throw-away database
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
