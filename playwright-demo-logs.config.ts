import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

// Exercise the same console checks against the two production bundles.
// A running dev server must never count as a preview.
export default defineConfig({
  ...base,
  testMatch: "demo-logs.spec.ts",
  webServer: ["react", "vue"].map((framework, index) => {
    const port = 5173 + index;
    return {
      command: `pnpm --filter @vellum/demo-${framework} exec vite preview --port ${port} --strictPort`,
      url: `http://localhost:${port}`,
      reuseExistingServer: false,
    };
  }),
});
