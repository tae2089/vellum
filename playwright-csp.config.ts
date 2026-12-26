import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

const url = "http://localhost:4175";

// Use the built SDK and production Vite output. No development scripts or styles.
export default defineConfig({
  ...base,
  projects:
    process.env.VELLUM_TEST_CHROME === "1"
      ? [{ name: "chrome", use: { browserName: "chromium", channel: "chrome" } }]
      : base.projects,
  testDir: "./tests/csp",
  testMatch: "csp-viewer.spec.ts",
  use: { ...base.use, baseURL: url, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  webServer: {
    command:
      "pnpm exec vite build tests/csp && pnpm exec vite preview tests/csp --port 4175 --strictPort",
    url,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
