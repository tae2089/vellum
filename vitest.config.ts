import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/tests/**/*.test.ts"],
    environment: "node",
    // Large synthetic files take over 5 seconds when the machine is busy.
    testTimeout: 30_000,
  },
});
