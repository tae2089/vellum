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

  // Switch to Table tool & insert a 2x2 table.
  await viewer.locator('[data-hwp-tool="table"]').click();
  await viewer.locator("[data-hwp-table-rows]").fill("2");
  await viewer.locator("[data-hwp-table-cols]").fill("2");
  await viewer.locator('[data-action="hwp-insert-table"]').click();

  // Switch to Memo tool & insert a memo.
  await viewer.locator('[data-hwp-tool="memo"]').click();
  await viewer.locator("[data-hwp-memo-author]").fill("검토자");
  await viewer.locator("[data-hwp-memo-text]").fill("표 제목 확인 필요");
  await viewer.locator('[data-action="hwp-insert-memo"]').click();

  // Switch to Export tool, verify localized password placeholders do not clip, and export HWPX/PDF.
  await viewer.locator('[data-hwp-tool="export"]').click();
  await viewer.locator('[data-hwp-export-format="hwpx"]').click();

  for (const locale of ["en", "ko"] as const) {
    await viewer.evaluate(async (el: VellumViewerElement, nextLocale) => {
      el.locale = nextLocale;
      await el.updateComplete;
    }, locale);
    const measurements = await viewer.evaluate((el: VellumViewerElement) => {
      const inputs = Array.from(
        el.shadowRoot?.querySelectorAll<HTMLInputElement>(
          '[data-hwp-export-group] input[type="password"]',
        ) ?? [],
      );
      const probe = document.createElement("span");
      probe.style.position = "fixed";
      probe.style.visibility = "hidden";
      probe.style.whiteSpace = "pre";
      document.body.appendChild(probe);
      try {
        return inputs.map((input) => {
          const style = getComputedStyle(input);
          probe.style.font = style.font;
          probe.textContent = input.placeholder;
          const textWidth = probe.getBoundingClientRect().width;
          const paddingX =
            Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
          const borderX =
            Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.borderRightWidth);
          return {
            name: input.name,
            placeholder: input.placeholder,
            boxWidth: input.getBoundingClientRect().width,
            requiredWidth: Math.ceil(textWidth + paddingX + borderX),
          };
        });
      } finally {
        probe.remove();
      }
    });
    expect(measurements.length, `password inputs (${locale})`).toBe(2);
    for (const m of measurements) {
      expect(m.boxWidth, `${locale} ${m.name} ("${m.placeholder}") clipped`).toBeGreaterThanOrEqual(
        m.requiredWidth,
      );
    }
  }

  const hwpxDownloadPromise = page.waitForEvent("download");
  await viewer.locator('[data-action="hwp-run-export"]').click();
  const hwpxDownload = await hwpxDownloadPromise;
  expect(hwpxDownload.suggestedFilename()).toMatch(/\.hwpx$/i);
  await expect(viewer.locator("[data-hwp-banners] .hwp-banner.success")).toBeVisible();

  await viewer.locator('[data-hwp-export-format="pdf"]').click();
  const pdfDownloadPromise = page.waitForEvent("download");
  await viewer.locator('[data-action="hwp-run-export"]').click();
  const pdfDownload = await pdfDownloadPromise;
  expect(pdfDownload.suggestedFilename()).toMatch(/\.pdf$/i);

  expect(errors, `unexpected browser errors: ${errors.join("\n")}`).toEqual([]);
});
