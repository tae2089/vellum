import path from "node:path";
import { expect, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { replaceDocument } from "./replace-document";

const FIXTURE_PDF = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");

test("applies permanent PDF redaction, blocks text recovery on reload, and handles shortcuts", async ({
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

  // Keyboard shortcut: Ctrl/Cmd+F opens search bar and Escape closes it
  await page.keyboard.press("ControlOrMeta+f");
  const searchBar = viewer.locator(".search-bar");
  const searchInput = viewer.locator(".search-input");
  await expect(searchBar).toBeVisible();
  await expect(searchInput).toBeVisible();
  await searchInput.fill("다람쥐");
  await searchInput.press("Enter");
  await expect(viewer.locator(".search-count")).toContainText("1 / 1", { timeout: 15_000 });
  await page.keyboard.press("Escape");
  await expect(searchBar).toBeHidden();

  // Stage 1: Mark a redaction rectangle over Page 1 content
  await annotate(viewer);
  const redactBtn = viewer.locator('button[data-tool="redact"]');
  await redactBtn.click();
  await expect(redactBtn).toHaveAttribute("aria-pressed", "true");

  const layer = viewer.locator('.page-slot[data-page="0"] .annotation-layer');
  const box = await layer.boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;

  await page.mouse.move(box.x + box.width * 0.08, box.y + box.height * 0.12);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.85, box.y + box.height * 0.45, { steps: 6 });
  await page.mouse.up();

  await expect(viewer.locator('.annot-item[data-annot-type="redact"]')).toHaveCount(1);
  const applyBtn = viewer.locator('button[data-action="apply-redactions"]');
  await expect(applyBtn).toBeEnabled();

  // Escape reverts active tool back to Select
  await page.keyboard.press("Escape");
  await expect(viewer.locator('button[data-tool="select"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Stage 2: Apply permanent redactions
  await applyBtn.click();
  await expect(viewer.locator('.annot-item[data-annot-type="redact"]')).toHaveCount(0, {
    timeout: 15_000,
  });
  await expect(applyBtn).toHaveCount(0);

  // Verify redacted text is no longer searchable via UI
  await page.keyboard.press("ControlOrMeta+f");
  await expect(searchInput).toBeVisible();
  await searchInput.fill("다람쥐");
  await searchInput.press("Enter");
  await expect(viewer.locator(".search-count")).toContainText("No results", { timeout: 15_000 });
  await page.keyboard.press("Escape");
  await expect(searchBar).toBeHidden();

  // Save redacted PDF binary and reload to prove permanent removal
  const savedBytes = await viewer.evaluate(async (el) => {
    const host = el as unknown as { saveDocument(): Promise<Uint8Array> };
    return Array.from(await host.saveDocument());
  });
  expect(savedBytes.length).toBeGreaterThan(1000);
  expect(Buffer.from(savedBytes.slice(0, 5)).toString("ascii")).toBe("%PDF-");

  await replaceDocument(viewer, {
    name: "redacted.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(savedBytes),
  });
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });

  const searchAfterReload = await viewer.evaluate(async (el) => {
    const host = el as unknown as {
      getEngine(): {
        search(query: string): Promise<{ matches: unknown[] }>;
      };
    };
    const engine = host.getEngine();
    const redacted = await engine.search("다람쥐");
    const intact = await engine.search("2페이지");
    return {
      redactedCount: redacted.matches.length,
      intactCount: intact.matches.length,
    };
  });
  expect(searchAfterReload.redactedCount).toBe(0);
  expect(searchAfterReload.intactCount).toBeGreaterThanOrEqual(1);

  expect(pageErrors).toEqual([]);
});
