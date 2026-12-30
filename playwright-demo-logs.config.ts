import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const reactPort = parsePositiveInt(process.env.VELLUM_REACT_PORT, 5173);
const vuePort = parsePositiveInt(process.env.VELLUM_VUE_PORT, 5174);

// Exercise the same console checks against the two production bundles.
// A running dev server must never count as a preview.
export default defineConfig({
  ...base,
  testMatch: "demo-logs.spec.ts",
  webServer: [
    { framework: "react", port: reactPort },
    { framework: "vue", port: vuePort },
  ].map(({ framework, port }) => ({
    command: `pnpm --filter @vellum-sdk/demo-${framework} exec vite preview --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
  })),
});
