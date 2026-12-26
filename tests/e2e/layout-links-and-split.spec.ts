import path from "node:path";
import { expect, test } from "@playwright/test";
import { confirmViewerAction } from "./confirm-viewer-action";

const LINKS_PDF = path.resolve(process.cwd(), "tests/fixtures/links-sample.pdf");
const KOREAN_PDF = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");

test("supports PDF links, view modes, Fit Page, page extraction, and bulk search redaction", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  await viewer.locator("#file-picker").setInputFiles(LINKS_PDF);
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });

  // External and internal PDF links
  const extLink = viewer.locator('.link-layer a[href="https://example.com"]');
  const intLink = viewer.locator('.link-layer button[data-dest-page="1"]');
  await expect(extLink).toBeVisible({ timeout: 15_000 });
  await expect(intLink).toBeVisible({ timeout: 15_000 });
  await intLink.click();
  await expect(viewer.locator(".page-input")).toHaveValue("2");

  // View modes & Fit Page
  const viewSelect = viewer.locator('select[data-action="view-mode"]');
  await viewSelect.selectOption("single");
  await expect(viewer.locator(".page-slot")).toHaveCount(1);

  await viewSelect.selectOption("facing");
  await expect(viewer.locator(".viewport.view-facing")).toBeVisible();
  await expect(viewer.locator(".page-slot")).toHaveCount(2);

  await viewSelect.selectOption("continuous");
  await expect(viewer.locator(".page-slot")).toHaveCount(2);
  await viewer.locator('button[data-action="fit-page"]').click();

  // Extract Page 2 (0-indexed 1) and reload to prove valid standalone PDF
  const extracted = await viewer.evaluate(async (el) => {
    const host = el as unknown as { extractPages(indices: number[]): Promise<Uint8Array> };
    return Array.from(await host.extractPages([1]));
  });
  expect(extracted.length).toBeGreaterThan(500);
  expect(Buffer.from(extracted.slice(0, 5)).toString("ascii")).toBe("%PDF-");

  await viewer.locator("#file-picker").setInputFiles({
    name: "extracted-p2.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(extracted),
  });
  await expect(viewer.locator("text=/ 1")).toBeVisible({ timeout: 15_000 });
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    "2페이지 링크 도착지",
    { timeout: 15_000 },
  );

  // Bulk search-match redaction on Korean sample PDF
  await viewer.locator("#file-picker").setInputFiles(KOREAN_PDF);
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press("ControlOrMeta+f");
  const searchInput = viewer.locator(".search-input");
  await expect(searchInput).toBeVisible();
  await searchInput.fill("다람쥐");
  await searchInput.press("Enter");
  await expect(viewer.locator(".search-count")).toContainText("1 / 1", { timeout: 15_000 });

  await viewer.locator('button[data-action="redact-matches"]').click();
  await confirmViewerAction(viewer);
  await expect(searchInput).toHaveValue("");
  await searchInput.fill("다람쥐");
  await searchInput.press("Enter");
  await expect(viewer.locator(".search-count")).toContainText("No results", { timeout: 15_000 });

  expect(pageErrors).toEqual([]);
});
