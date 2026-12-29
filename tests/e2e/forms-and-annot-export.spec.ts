import path from "node:path";
import { expect, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { replaceDocument } from "./replace-document";

const ACROFORM_PDF = path.resolve(process.cwd(), "tests/fixtures/acroform-sample.pdf");

test("edits AcroForm fields, persists on save/reload, and exports flattened PDF with annotations", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  await viewer.locator("#file-picker").setInputFiles(ACROFORM_PDF);
  await expect(viewer.locator("text=/ 1")).toBeVisible({ timeout: 15_000 });

  const nameInput = viewer.locator('input[data-field-name="applicant_name"]');
  const agreeBox = viewer.locator('input[data-field-name="agree_terms"]');
  await expect(nameInput).toBeVisible({ timeout: 15_000 });
  await expect(agreeBox).toBeVisible({ timeout: 15_000 });

  await nameInput.fill("홍길동");
  await nameInput.dispatchEvent("change");
  await agreeBox.check();
  await agreeBox.dispatchEvent("change");
  await page.waitForTimeout(250);

  // Add expanded annotations: underline & freeText
  await annotate(viewer);
  await viewer.locator('button[data-tool="underline"]').click();
  const layer = viewer.locator('.page-slot[data-page="0"] .annotation-layer');
  const box = await layer.boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.1);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.14, { steps: 4 });
  await page.mouse.up();
  await expect(viewer.locator('.annot-item[data-annot-type="underline"]')).toHaveCount(1);

  await viewer.locator('button[data-tool="freeText"]').click();
  await viewer.locator(".note-input").fill("검토 완료");
  await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.45);
  await expect(viewer.locator('.annot-item[data-annot-type="freeText"]')).toHaveCount(1);

  // Flatten export does not mutate live doc and returns valid %PDF- binary
  const flattenedBytes = await viewer.evaluate(async (el) => {
    const host = el as unknown as {
      saveDocument(opts?: { includeAnnotations?: boolean; flatten?: boolean }): Promise<Uint8Array>;
    };
    return Array.from(await host.saveDocument({ includeAnnotations: true, flatten: true }));
  });
  expect(flattenedBytes.length).toBeGreaterThan(1000);
  expect(Buffer.from(flattenedBytes.slice(0, 5)).toString("ascii")).toBe("%PDF-");

  // Save edited form binary and reload to verify persistence
  const savedBytes = await viewer.evaluate(async (el) => {
    const host = el as unknown as { saveDocument(): Promise<Uint8Array> };
    return Array.from(await host.saveDocument());
  });
  expect(savedBytes.length).toBeGreaterThan(1000);
  expect(Buffer.from(savedBytes.slice(0, 5)).toString("ascii")).toBe("%PDF-");

  await replaceDocument(viewer, {
    name: "acroform-edited.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(savedBytes),
  });
  await expect(nameInput).toHaveValue("홍길동", { timeout: 15_000 });
  await expect(agreeBox).toBeChecked({ timeout: 15_000 });

  // Verify flattened PDF loads cleanly too
  await replaceDocument(viewer, {
    name: "acroform-flattened.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(flattenedBytes),
  });
  await expect(viewer.locator("text=/ 1")).toBeVisible({ timeout: 15_000 });

  expect(pageErrors).toEqual([]);
});
