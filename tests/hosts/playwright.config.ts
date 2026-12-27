import { defineConfig } from "@playwright/test";
import { address, targets } from "./targets.mjs";

const mode = process.env.VELLUM_HOST_MODE === "preview" ? "preview" : "dev";
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  timeout: 35000,
  workers: 3,
  projects: targets.map((name: string) => ({
    name,
    grepInvert: name === "svelte" ? undefined : /Svelte replaces/,
    use: { baseURL: address(name).url, browserName: "chromium" },
  })),
  webServer: targets.map((name: string) => ({
    command: `node tests/hosts/serve.mjs ${name} ${mode}`,
    cwd: process.cwd(),
    url: address(name).url,
    timeout: 120000,
  })),
});
