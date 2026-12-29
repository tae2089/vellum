import path from "node:path";
import { expect, test } from "@playwright/test";
import { annotate, openComments, pressMore } from "../more-menu";

const SAMPLE_PDF = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");

test("supports annotation review panel (replies, status, filters), stamps, watermarks, and XFDF roundtrip", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  await viewer.locator("#file-picker").setInputFiles(SAMPLE_PDF);
  await expect(viewer.locator('.page-slot[data-page="0"] canvas')).toBeVisible({ timeout: 15_000 });

  // Add a Note annotation
  await annotate(viewer);
  await viewer.locator('button[data-tool="note"]').click();
  await viewer.locator(".note-input").fill("검토할 메모");
  const layer = viewer.locator('.page-slot[data-page="0"] .annotation-layer');
  const box = await layer.boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.3);
  await expect(viewer.locator('.annot-item[data-annot-type="note"]')).toBeVisible({
    timeout: 10_000,
  });

  // Open Comments sidebar tab, add reply, change status to accepted, and filter
  await openComments(viewer);
  const reviewItem = viewer.locator(".review-item").first();
  await expect(reviewItem).toContainText("검토할 메모");

  await reviewItem.locator(".reply-input").fill("검토 의견입니다");
  await reviewItem.locator('button[data-action="submit-reply"]').click();
  await expect(reviewItem.locator(".review-reply")).toContainText("검토 의견입니다");

  await reviewItem.locator('select[data-action="set-status"]').selectOption("accepted");
  await viewer.locator('select[data-filter="status"]').selectOption("accepted");
  await expect(viewer.locator(".review-item")).toHaveCount(1);
  await viewer.locator('select[data-filter="status"]').selectOption("rejected");
  await expect(viewer.locator(".review-empty")).toBeVisible();
  await viewer.locator('select[data-filter="status"]').selectOption("all");

  // Place APPROVED stamp and add a watermark
  await viewer.locator('button[data-tool="stamp"]').click();
  await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.25);
  await expect(viewer.locator('.annot-item[data-annot-type="stamp"]')).toHaveAttribute(
    "data-stamp-label",
    "APPROVED",
  );
  await pressMore(viewer, "add-watermark");
  await viewer.locator(".watermark-dialog button[type=submit]").click();
  await expect(viewer.locator('.annot-item[data-annot-type="watermark"]')).toBeVisible();

  // Verify XFDF export & re-import preserves reply, status, stamp, and watermark
  const xfdf = await viewer.evaluate(async (el) => {
    const v = el as HTMLElement & {
      exportXfdf: () => Promise<string>;
      importXfdf: (xml: string) => Promise<number>;
    };
    const exported = await v.exportXfdf();
    await v.importXfdf(exported);
    return exported;
  });
  expect(xfdf).toContain("inreplyto=");
  expect(xfdf).toContain('state="Accepted"');
  expect(xfdf).toContain('icon="APPROVED"');
  expect(xfdf).toContain("<watermark");

  expect(pageErrors).toEqual([]);
});
