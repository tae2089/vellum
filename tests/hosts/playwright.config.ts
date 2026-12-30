import { defineConfig } from "@playwright/test";
import { address, targets } from "./targets.mjs";

const full = process.env.VELLUM_MATRIX === "full";
const browsers = full ? (["chromium", "firefox", "webkit"] as const) : (["chromium"] as const);
const mode = process.env.VELLUM_HOST_MODE === "preview" ? "preview" : "dev";
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  testIgnore: "**/real-document-*.spec.ts",
  timeout: 35000,
  workers: 3,
  projects: targets.flatMap((name: string) =>
    browsers.map((browserName) => ({
      name: full ? `${name}-${browserName}` : name,
      grepInvert: name === "svelte" ? undefined : /Svelte replaces/,
      use: {
        baseURL: address(name).url,
        browserName,
        trace: "retain-on-failure",
        screenshot: "only-on-failure",
      },
    })),
  ),
  webServer: targets.map((name: string) => ({
    command: `node tests/hosts/serve.mjs ${name} ${mode}`,
    cwd: process.cwd(),
    url: address(name).url,
    timeout: 120000,
  })),
});
