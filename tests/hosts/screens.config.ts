import { defineConfig } from "@playwright/test";
import { address } from "./targets.mjs";

// Every screen test, on the web component in Chromium. The journeys cover the other hosts and
// browsers. `--shard=1/4` runs a quarter of them.
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  testIgnore: ["*journey.spec.ts", "**/real-document-*.spec.ts"],
  timeout: 45000,
  retries: 1,
  workers: 4,
  fullyParallel: true,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  projects: [
    {
      name: "wc",
      grepInvert: /Svelte replaces/,
      use: {
        baseURL: address("wc").url,
        browserName: "chromium",
        trace: "retain-on-failure",
        screenshot: "only-on-failure",
      },
    },
  ],
  webServer: {
    command: "node tests/hosts/serve.mjs wc dev",
    cwd: process.cwd(),
    url: address("wc").url,
    timeout: 120000,
  },
});
