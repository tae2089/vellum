import path from "node:path";
import { expect, test } from "@playwright/test";
import { annotate } from "../more-menu";

const FIXTURE_PDF = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");

test("creates, undoes/redoes, deletes, and round-trips XFDF annotations with merged Korean search", async ({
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

  const layer = viewer.locator('.page-slot[data-page="0"] .annotation-layer');
  const box = await layer.boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;

  // Highlight
  await annotate(viewer);
  await viewer.locator('button[data-tool="highlight"]').click();
  await page.mouse.move(box.x + box.width * 0.12, box.y + box.height * 0.12);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.17, { steps: 6 });
  await page.mouse.up();
  await expect(viewer.locator('.annot-item[data-annot-type="highlight"]')).toBeVisible();

  // Rectangle
  await viewer.locator('button[data-tool="rectangle"]').click();
  await page.mouse.move(box.x + box.width * 0.12, box.y + box.height * 0.24);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.36, { steps: 6 });
  await page.mouse.up();
  await expect(viewer.locator('.annot-item[data-annot-type="rectangle"]')).toBeVisible();

  // Ink
  await viewer.locator('button[data-tool="ink"]').click();
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.26);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.72, box.y + box.height * 0.31, { steps: 4 });
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.25, { steps: 4 });
  await page.mouse.move(box.x + box.width * 0.86, box.y + box.height * 0.34, { steps: 4 });
  await page.mouse.up();
  await expect(viewer.locator('.annot-svg[data-annot-type="ink"] polyline')).toBeVisible();

  // Note (Korean)
  await viewer.locator('button[data-tool="note"]').click();
  await viewer.locator(".note-input").fill("한글 검토 메모");
  await page.mouse.click(box.x + box.width * 0.59, box.y + box.height * 0.26);
  await expect(
    viewer.locator('.annot-item[data-annot-type="note"][data-contents="한글 검토 메모"]'),
  ).toBeVisible();
  await expect(viewer.locator("[data-annot-id]")).toHaveCount(4);

  // Undo & Redo
  const undoBtn = viewer.locator('button[data-action="undo"]');
  const redoBtn = viewer.locator('button[data-action="redo"]');
  await undoBtn.click();
  await expect(viewer.locator("[data-annot-id]")).toHaveCount(3);
  await expect(redoBtn).toBeEnabled();
  await redoBtn.click();
  await expect(viewer.locator("[data-annot-id]")).toHaveCount(4);

  // Select + Delete + Undo
  await viewer.locator('button[data-tool="select"]').click();
  await viewer.locator('.annot-item[data-annot-type="rectangle"]').click();
  await viewer.locator('button[data-action="delete"]').click();
  await expect(viewer.locator("[data-annot-id]")).toHaveCount(3);
  await undoBtn.click();
  await expect(viewer.locator("[data-annot-id]")).toHaveCount(4);

  // XFDF export & real #xfdf-picker import round-trip
  const xfdf = await viewer.evaluate(async (el) => {
    const host = el as unknown as { exportXfdf(): Promise<string> };
    return host.exportXfdf();
  });
  expect(xfdf).toContain("<xfdf");
  expect(xfdf).toContain("<highlight");
  expect(xfdf).toContain("<square");
  expect(xfdf).toContain("<ink");
  expect(xfdf).toContain("<text");
  expect(xfdf).toContain("한글 검토 메모");

  await viewer.evaluate(async (el) => {
    const host = el as unknown as { getEngine(): { clearAnnotations(): Promise<boolean> } };
    await host.getEngine().clearAnnotations();
  });
  await viewer.locator("#xfdf-picker").setInputFiles({
    name: "roundtrip.xfdf",
    mimeType: "application/xml",
    buffer: Buffer.from(xfdf, "utf-8"),
  });
  await expect(viewer.locator("[data-annot-id]")).toHaveCount(4);
  await expect(
    viewer.locator('.annot-item[data-annot-type="note"][data-contents="한글 검토 메모"]'),
  ).toBeVisible();

  // Verify merged Korean search highlight and top toolbar stays visible
  await viewer.getByRole("button", { name: "Search" }).click();
  const searchInput = viewer.locator(".search-input");
  await searchInput.fill("페이지");
  await searchInput.press("Enter");
  await expect(viewer.locator(".search-count")).toContainText("1 / 3", { timeout: 10_000 });
  await expect(viewer.locator('.page-slot[data-page="0"] .search-hit.active')).toHaveCount(1);
  await expect(viewer.locator(".toolbar")).toBeInViewport();

  expect(pageErrors).toEqual([]);
});
