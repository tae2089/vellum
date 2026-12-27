import { defineConfig } from "@playwright/test";

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseWorkers(): number | undefined {
  const raw = process.env.VELLUM_PW_WORKERS;
  if (raw) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return process.env.CI ? 2 : undefined;
}

const reactPort = parsePositiveInt(process.env.VELLUM_REACT_PORT, 5173);
const vuePort = parsePositiveInt(process.env.VELLUM_VUE_PORT, 5174);

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  workers: parseWorkers(),
  use: {
    baseURL: `http://localhost:${reactPort}`,
  },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
    { name: "firefox", use: { browserName: "firefox" } },
  ],
  webServer: [
    {
      command: `pnpm dev:react --port ${reactPort} --strictPort`,
      url: `http://localhost:${reactPort}`,
      // Never reuse a personal dev server during automated verification (#1402).
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `pnpm dev:vue --port ${vuePort} --strictPort`,
      url: `http://localhost:${vuePort}`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
