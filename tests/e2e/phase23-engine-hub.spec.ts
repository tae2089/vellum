import path from "node:path";
import { expect, test } from "@playwright/test";
import { openTool } from "../more-menu";

const KOREAN_PDF = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");

test("opens integrated Tools Hub inside <vellum-viewer> and switches across all 5 Phase 23 tabs", async ({
  page,
}, testInfo) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await viewer.locator("#file-picker").setInputFiles(KOREAN_PDF);
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    "Vellum 한글",
    { timeout: 15_000 },
  );

  // Each document tool opens from the More menu as a panel beside the page.
  const drawer = viewer.locator("vellum-tools-hub .hub-drawer");
  for (const tool of ["layers", "attachments", "measurements", "diff", "security"] as const) {
    await openTool(viewer, tool);
    await expect(drawer).toHaveAttribute("data-active-tool", tool);
  }

  await expect(drawer.locator("vellum-encryption-dialog")).toBeVisible();
  await expect(drawer.locator("vellum-signer-workflow-panel")).toBeVisible();

  if (process.env.SAVE_SCREENSHOT === "1" && testInfo.project.name === "chromium") {
    await page.screenshot({ path: "/tmp/phase23-engine-hub.png", fullPage: false });
  }

  await drawer.locator('button[data-action="close-tools-hub"]').click();
  await expect(drawer).toBeHidden();
  expect(pageErrors).toEqual([]);
});
