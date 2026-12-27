import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  type DemoFramework,
  type DemoServerMode,
  startIsolatedDemoServer,
} from "./isolated-server";

interface IsolationAudit {
  initialIsolated: boolean;
  reopenIsolated: boolean;
  headerIssues: number;
}

async function runReopenScenario(
  page: Page,
  url: string,
): Promise<{
  steps: string[];
  audit: IsolationAudit;
}> {
  const steps: string[] = [];
  let headerIssues = 0;

  page.on("response", (res) => {
    const resUrl = res.url();
    const isRelevant =
      resUrl === url || resUrl.includes("/vellum-assets/") || /worker/i.test(resUrl);
    if (!isRelevant) return;
    const headers = res.headers();
    if (
      headers["cross-origin-opener-policy"] !== "same-origin" ||
      headers["cross-origin-embedder-policy"] !== "require-corp"
    ) {
      headerIssues += 1;
    }
  });

  await page.goto(url, { waitUntil: "domcontentloaded" });
  const initialIsolated = await page.evaluate(() => self.crossOriginIsolated);
  expect(initialIsolated).toBe(true);
  steps.push("initial-isolation");

  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  const pdf = path.resolve("tests/fixtures/korean-sample.pdf");

  await viewer.locator("#file-picker").setInputFiles(pdf);
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    "Vellum 한글",
    { timeout: 15_000 },
  );
  await expect(viewer.locator(".badge.ok")).toHaveText("SAB: ON");
  steps.push("initial-open");

  const searchToggle = viewer.locator('button[data-action="toggle-search"]');
  await searchToggle.click();
  const searchInput = viewer.locator(".search-input");
  await searchInput.fill("Vellum");
  await viewer.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  await expect(viewer.locator(".search-count")).toContainText("1 / 1", { timeout: 10_000 });
  steps.push("initial-search");

  await viewer.evaluate((host) =>
    (host as HTMLElement & { clearDocument(): void }).clearDocument(),
  );
  await expect(viewer.locator(".empty-state")).toBeVisible();
  steps.push("close-document");

  await viewer.locator("#file-picker").setInputFiles(pdf);
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    "Vellum 한글",
    { timeout: 15_000 },
  );
  await expect(viewer.locator(".badge.ok")).toHaveText("SAB: ON");
  const reopenIsolated = await page.evaluate(() => self.crossOriginIsolated);
  expect(reopenIsolated).toBe(true);
  steps.push("reopen-isolation");

  await viewer
    .getByRole("toolbar", { name: "Document toolbar" })
    .getByRole("button", { name: "Next", exact: true })
    .click();
  await expect(viewer.locator('.page-slot[data-page="1"] .text-layer')).toContainText("2페이지", {
    timeout: 10_000,
  });
  await expect(viewer.locator(".page-input")).toHaveValue("2");
  steps.push("reopen-page-2");

  if (!(await searchInput.isVisible().catch(() => false))) {
    await searchToggle.click();
  }
  await searchInput.fill("2페이지");
  await viewer.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  await expect(viewer.locator(".search-count")).toContainText("1 / 1", { timeout: 10_000 });
  steps.push("reopen-search");

  expect(headerIssues).toBe(0);
  steps.push("coop-coep-headers");

  return { steps, audit: { initialIsolated, reopenIsolated, headerIssues } };
}

const MATRIX: Array<{ framework: DemoFramework; mode: DemoServerMode }> = [
  { framework: "react", mode: "dev" },
  { framework: "react", mode: "preview" },
  { framework: "vue", mode: "dev" },
  { framework: "vue", mode: "preview" },
];

for (const { framework, mode } of MATRIX) {
  test(`${framework} (${mode}) reopens PDF after search with isolation intact (#1378)`, async ({
    page,
    browserName,
  }) => {
    const server = await startIsolatedDemoServer({ framework, mode });
    try {
      const { steps } = await runReopenScenario(page, server.url);
      // Summary intentionally records only browser, mode, framework, and passed steps (#1378).
      console.info(JSON.stringify({ browser: browserName, mode, framework, passedSteps: steps }));
    } finally {
      await server.close();
    }
  });
}
