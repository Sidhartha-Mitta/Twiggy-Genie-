import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["packages/*/test/**/*.test.ts", "apps/*/test/unit/**/*.test.ts", "evals/test/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "integration",
          include: ["apps/*/test/integration/**/*.test.ts"],
          globalSetup: ["apps/api/test/integration/global-setup.ts"],
          // Tests share one database; run files one after another.
          fileParallelism: false,
          testTimeout: 20_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
