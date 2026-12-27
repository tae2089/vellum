import { defineConfig } from "@playwright/test";

const targets = ["angular21", "angular22", "svelte"];
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  timeout: 25000,
  workers: 2,
  projects: targets.map((name, i) => ({
    name,
    grepInvert: name === "svelte" ? undefined : /Svelte replaces/,
    use: { baseURL: `http://localhost:${5280 + i}`, browserName: "chromium" },
  })),
  webServer: targets.map((name, i) => ({
    command: `node tests/hosts/serve.mjs ${name} ${5280 + i}`,
    cwd: process.cwd(),
    url: `http://localhost:${5280 + i}`,
  })),
});
