import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "../e2e/replace-document.js";

test("opens korean-sample.hwp, edits text inside vellum-viewer, and exports HWPX and PDF", async ({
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
  await expect(viewer.locator(".page-slot canvas").first(), "rendered HWP page").toBeVisible();

  await viewer.locator('[data-action="more"]').click();
  await viewer.locator('[data-action="tool-hwp-edit"]').click();

  const toolsHub = viewer.locator("vellum-tools-hub[open]");
  await expect(toolsHub).toBeVisible();
  const editor = toolsHub.locator("vellum-hwp-editor");
  await expect(editor).toBeVisible();

  const updatedText = "Vellum HWP 편집 통합 테스트 문구";
  const textarea = editor.locator("textarea");
  await textarea.fill(updatedText);
  await editor.locator("button.apply-btn").click();

  await expect
    .poll(async () =>
      viewer.evaluate(async (el: VellumViewerElement) => {
        const text = await el.getEngine().getPageText(0);
        return text.fullText;
      }),
    )
    .toContain(updatedText);

  const hwpxDownloadPromise = page.waitForEvent("download");
  await editor.getByRole("button", { name: /Export HWPX|HWPX 내보내기/i }).click();
  const hwpxDownload = await hwpxDownloadPromise;
  expect(hwpxDownload.suggestedFilename()).toMatch(/\.hwpx$/i);

  const pdfDownloadPromise = page.waitForEvent("download");
  await editor.getByRole("button", { name: /Convert to PDF|PDF로 변환|PDF/i }).click();
  const pdfDownload = await pdfDownloadPromise;
  expect(pdfDownload.suggestedFilename()).toMatch(/\.pdf$/i);

  expect(errors, `unexpected browser errors: ${errors.join("\n")}`).toEqual([]);
});
