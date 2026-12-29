import path from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { annotate } from "../more-menu";
import { confirmViewerAction } from "./confirm-viewer-action";
import { replaceDocument } from "./replace-document";

const FIXTURE_PDF = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");

test("manipulates PDF pages, reloads saved binary, and round-trips signature pad XFDF", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });

  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  await viewer.locator("#file-picker").setInputFiles(FIXTURE_PDF);
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer span').first()).toContainText(
    "Vellum 한글 PDF 렌더링 테스트",
    { timeout: 15_000 },
  );

  // Merge same 2-page PDF -> 4 pages
  await viewer.locator("#merge-picker").setInputFiles(FIXTURE_PDF);
  await expect(viewer.locator("text=/ 4")).toBeVisible({ timeout: 15_000 });

  // Rotate page 2 (0-indexed 1), swap page 1 & 2, delete page 4 (0-indexed 3) -> 3 pages
  const waitForPageEdit = () =>
    viewer.evaluate((el) => (el as VellumViewerElement).getEngine().getPendingEdits());
  await viewer.locator('[data-thumb-page="1"] [data-page-action="rotate"]').click();
  await waitForPageEdit();
  await viewer.locator('[data-thumb-page="0"] [data-page-action="move-down"]').click();
  await waitForPageEdit();
  await viewer.locator('[data-thumb-page="3"] [data-page-action="delete"]').click();
  await confirmViewerAction(viewer);
  await expect(viewer.locator("text=/ 3")).toBeVisible({ timeout: 15_000 });

  // Save edited PDF binary and reload to prove real PDFium persistence
  const savedBytes = await viewer.evaluate(async (el) => {
    const host = el as unknown as { saveDocument(): Promise<Uint8Array> };
    return Array.from(await host.saveDocument());
  });
  expect(savedBytes.length).toBeGreaterThan(1000);
  const header = Buffer.from(savedBytes.slice(0, 5)).toString("ascii");
  expect(header).toBe("%PDF-");

  await replaceDocument(viewer, {
    name: "edited.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(savedBytes),
  });
  await expect(viewer.locator("text=/ 3")).toBeVisible({ timeout: 15_000 });
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    "2페이지 — E2E 검증",
    { timeout: 15_000 },
  );

  // Open Signature Pad modal, draw signature, apply and stamp on Page 1
  await annotate(viewer);
  await viewer.locator('button[data-tool="signature"]').click();
  const modal = viewer.locator("vellum-signature-modal");
  const sigCanvas = modal.locator(".signature-canvas");
  await expect(sigCanvas).toBeVisible();
  const cBox = await sigCanvas.boundingBox();
  expect(cBox).not.toBeNull();
  if (!cBox) return;

  await page.mouse.move(cBox.x + 60, cBox.y + 95);
  await page.mouse.down();
  await page.mouse.move(cBox.x + 140, cBox.y + 45, { steps: 5 });
  await page.mouse.move(cBox.x + 220, cBox.y + 110, { steps: 5 });
  await page.mouse.move(cBox.x + 310, cBox.y + 65, { steps: 5 });
  await page.mouse.up();
  await modal.locator('button[data-sig-action="apply"]').click();
  await expect(modal).toBeHidden();

  const layer = viewer.locator('.page-slot[data-page="0"] .annotation-layer');
  const lBox = await layer.boundingBox();
  expect(lBox).not.toBeNull();
  if (!lBox) return;
  await page.mouse.click(lBox.x + lBox.width * 0.5, lBox.y + lBox.height * 0.5);

  const sigImg = viewer.locator('.annot-item[data-annot-type="signature"] img');
  await expect(sigImg).toBeVisible();
  expect(await sigImg.getAttribute("src")).toMatch(/^data:image\/png;base64,/);

  // Undo -> 0, Redo -> 1
  await viewer.locator('button[data-action="undo"]').click();
  await expect(viewer.locator("[data-annot-id]")).toHaveCount(0);
  await viewer.locator('button[data-action="redo"]').click();
  await expect(viewer.locator("[data-annot-id]")).toHaveCount(1);

  // XFDF export & real #xfdf-picker import round-trip
  const xfdf = await viewer.evaluate(async (el) => {
    const host = el as unknown as { exportXfdf(): Promise<string> };
    return host.exportXfdf();
  });
  expect(xfdf).toContain("<stamp");
  expect(xfdf).toContain("<imagedata>data:image/png;base64,");

  await viewer.evaluate(async (el) => {
    const host = el as unknown as { getEngine(): { clearAnnotations(): Promise<boolean> } };
    await host.getEngine().clearAnnotations();
  });
  await viewer.locator("#xfdf-picker").setInputFiles({
    name: "sig-roundtrip.xfdf",
    mimeType: "application/xml",
    buffer: Buffer.from(xfdf, "utf-8"),
  });
  await expect(sigImg).toBeVisible();

  await expect(viewer.locator(".toolbar")).toBeInViewport();
  expect(pageErrors).toEqual([]);
});
