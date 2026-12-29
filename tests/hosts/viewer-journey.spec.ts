import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { verifyRemoval } from "./verify-removal";

test("Viewer journey recovers, searches, annotates and reopens a downloaded PDF", async ({
  page,
}, info) => {
  await page.goto("/");
  if (info.project.name.split("-")[0] === "vue34") {
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, "fixture")?.version))
      .toMatch(/^3[.]4[.]/);
  }
  const viewer = page.locator("vellum-viewer");
  const picker = viewer.locator("#file-picker");
  await picker.setInputFiles({
    name: "bad.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-broken"),
  });
  await expect(viewer.locator(".error-banner")).toBeVisible();
  await picker.setInputFiles("tests/fixtures/korean-sample.pdf");
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText("한글 PDF");
  await expect(viewer.locator(".error-banner")).toHaveCount(0);
  const search = viewer.locator('[data-action="toggle-search"]');
  await search.click();
  await viewer.locator(".search-input").fill("2페이지");
  await viewer.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  await expect(viewer.locator(".search-count")).toContainText("1 / 1");
  const input = viewer.locator(".page-input");
  await expect(input).toHaveValue("2");
  await search.click();
  await input.fill("1");
  await input.press("Enter");
  const first = viewer.locator('.page-slot[data-page="0"]');
  await expect(first.locator(".text-layer")).toBeInViewport();
  await annotate(viewer);
  await viewer.locator('[data-tool="rectangle"]').click();
  const layer = first.locator(".annotation-layer");
  // Wait for page navigation to settle before resolving drag coordinates.
  await expect(input).toHaveValue("1");
  await layer.hover({ position: { x: 80, y: 120 } });
  const box = await layer.boundingBox();
  if (!box) throw Error("Missing annotation layer");
  await page.mouse.move(box.x + box.width * 0.12, box.y + box.height * 0.24);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.36, { steps: 6 });
  await page.mouse.up();
  const rect = first.locator('.annot-item[data-annot-type="rectangle"]');
  await expect(rect).toHaveCount(1);
  const download = page.waitForEvent("download", { timeout: 8000 });
  await viewer.locator('[data-action="save-pdf"]').click();
  const file = info.outputPath("reopened.pdf");
  await (await download).saveAs(file);
  expect(readFileSync(file).subarray(0, 5).toString()).toBe("%PDF-");
  await page.reload();
  await picker.setInputFiles(file);
  await expect(viewer.locator(".page-input + span")).toHaveText("/ 2");
  await expect(rect).toHaveCount(1);
  await verifyRemoval(page, "viewer");
});
