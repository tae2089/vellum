import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "../e2e/replace-document.js";

test("switches HWP viewer from View to Option D Edit mode and edits text/format/paragraph", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
  });

  const buffer = await readFile(resolve("tests/fixtures/korean-sample.hwp"));
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "korean-sample.hwp",
    mimeType: "application/x-hwp",
    buffer,
  });
  await expect(viewer.locator(".page-slot canvas").first()).toBeVisible();

  // View mode hides the left edit rail and options strip.
  await expect(viewer.locator(".mode-switch")).toBeVisible();
  await expect(viewer.locator(".hwp-rail")).toHaveCount(0);
  await expect(viewer.locator(".hwp-options")).toHaveCount(0);

  // Switch to Edit mode.
  await viewer.locator('.mode-switch button[data-mode="annotate"]').click();
  await expect(viewer.locator(".hwp-rail")).toBeVisible();
  await expect(viewer.locator(".hwp-options")).toBeVisible();
  await expect(viewer.locator("[data-hwp-inline-editor]")).toBeVisible();

  // Edit text and verify dirty badge + live engine update.
  const updatedText = "Vellum HWP Option D 편집 완료";
  await viewer.locator(".hwp-inline-input").fill(updatedText);
  await expect(viewer.locator(".hwp-badge-warn")).toBeVisible();
  await viewer.locator('[data-action="hwp-apply-text"]').click();

  await expect
    .poll(async () =>
      viewer.evaluate(async (el: VellumViewerElement) => {
        return (await el.getEngine().getPageText(0)).fullText;
      }),
    )
    .toContain(updatedText);
  await expect(viewer.locator(".hwp-badge-warn")).toHaveCount(0);

  // Switch to Format tool & toggle Bold.
  await viewer.locator('[data-hwp-tool="format"]').click();
  await viewer.locator('[data-hwp-format="bold"]').click();
  await expect(viewer.locator('[data-hwp-format="bold"]')).toHaveAttribute("aria-pressed", "true");

  // Switch to Paragraph tool & insert a paragraph.
  await viewer.locator('[data-hwp-tool="paragraph"]').click();
  await viewer.locator('[data-hwp-align="center"]').click();
  await expect(viewer.locator('[data-hwp-align="center"]')).toHaveAttribute("aria-pressed", "true");
  await viewer.locator('[data-action="hwp-insert-para"]').click();

  expect(errors, `unexpected browser errors: ${errors.join("\n")}`).toEqual([]);
});
