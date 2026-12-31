import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { expect, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "../e2e/replace-document.js";

function createTestPng(): Buffer {
  const width = 32;
  const height = 32;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 4] = 0x0e;
      raw[row + 2 + x * 4] = 0x6b;
      raw[row + 3 + x * 4] = 0x52;
      raw[row + 4 + x * 4] = 0xff;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    let crc = 0xffffffff;
    for (const byte of body) {
      crc ^= byte;
      for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const outCrc = Buffer.alloc(4);
    outCrc.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
    return Buffer.concat([len, body, outCrc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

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

  // View mode hides the left edit rail and options strip, and shows the horizontal document ruler.
  await expect(viewer.locator(".mode-switch")).toBeVisible();
  await expect(viewer.locator(".hwp-rail")).toHaveCount(0);
  await expect(viewer.locator(".hwp-options")).toHaveCount(0);
  const rulerToggle = viewer.locator('[data-action="toggle-ruler"]');
  await expect(rulerToggle).toHaveAttribute("aria-pressed", "true");
  await expect(viewer.locator("[data-doc-ruler]")).toBeVisible();
  await expect(viewer.locator('[data-ruler-margin="left"]')).toBeVisible();
  await expect(viewer.locator('[data-ruler-margin="right"]')).toBeVisible();
  await rulerToggle.click();
  await expect(viewer.locator("[data-doc-ruler]")).toHaveCount(0);
  await rulerToggle.click();
  await expect(viewer.locator("[data-doc-ruler]")).toBeVisible();

  // Switch to Edit mode: merged Text+Format bar + direct in-place editor on the A4 sheet.
  await viewer.locator('.mode-switch button[data-mode="annotate"]').click();
  await expect(viewer.locator(".hwp-rail")).toBeVisible();
  await expect(viewer.locator('[data-hwp-tool="format"]')).toHaveCount(0);
  await expect(viewer.locator('[data-action="hwp-apply-text"]')).toHaveCount(0);
  await expect(viewer.locator(".hwp-options")).toBeVisible();
  await expect(viewer.locator("[data-hwp-sync-status]")).toBeVisible();
  await expect(viewer.locator("[data-hwp-direct-tag]")).toBeVisible();

  // Verify control heights/label centers align inside merged Text+Format bar.
  const formatMetrics = await viewer.evaluate((el: VellumViewerElement) => {
    const wrap = el.shadowRoot?.querySelector(".hwp-options .hwp-select-wrap");
    const label = el.shadowRoot?.querySelector(".hwp-options .hwp-select-label");
    const color = el.shadowRoot?.querySelector(".hwp-options .hwp-color-wrap");
    const bold = el.shadowRoot?.querySelector('[data-hwp-format="bold"]');
    const rect = (node: Element | null | undefined) => {
      const r = node?.getBoundingClientRect();
      return r ? { h: r.height, cy: r.top + r.height / 2 } : null;
    };
    return { wrap: rect(wrap), label: rect(label), color: rect(color), bold: rect(bold) };
  });
  expect(formatMetrics.wrap).toBeTruthy();
  expect(formatMetrics.label).toBeTruthy();
  expect(formatMetrics.color).toBeTruthy();
  expect(formatMetrics.bold).toBeTruthy();
  if (formatMetrics.wrap && formatMetrics.label && formatMetrics.color && formatMetrics.bold) {
    expect(Math.abs(formatMetrics.wrap.h - formatMetrics.bold.h)).toBeLessThanOrEqual(1);
    expect(Math.abs(formatMetrics.label.cy - formatMetrics.bold.cy)).toBeLessThanOrEqual(1);
    expect(Math.abs(formatMetrics.color.h - formatMetrics.bold.h)).toBeLessThanOrEqual(1);
    expect(Math.abs(formatMetrics.color.cy - formatMetrics.bold.cy)).toBeLessThanOrEqual(1);
  }

  // Edit text directly in place over Paragraph 1 and verify auto-commit without Apply button.
  const updatedText = "Vellum HWP Option D 편집 완료";
  const inplaceInput = viewer.locator("[data-hwp-inplace-input]");
  await expect(inplaceInput).toBeVisible();
  await inplaceInput.fill(updatedText);
  await expect
    .poll(async () =>
      viewer.evaluate(async (el: VellumViewerElement) => {
        return (await el.getEngine().getPageText(0)).fullText;
      }),
    )
    .toContain(updatedText);
  await expect(viewer.locator("[data-hwp-sync-status]")).toHaveAttribute(
    "data-hwp-sync-status",
    "synced",
  );

  // Apply partial Bold to substring [0..6] and confirm editor blurs to reveal styled canvas.
  await inplaceInput.click();
  await expect(viewer.locator("[data-hwp-inplace-editor]")).toHaveAttribute("data-focused", "");
  await inplaceInput.evaluate((el: HTMLTextAreaElement) => {
    el.setSelectionRange(0, 6);
    el.dispatchEvent(new Event("select", { bubbles: true }));
  });
  await viewer.locator(".hwp-options .hwp-select").selectOption("16");
  await viewer.locator('[data-hwp-format="bold"]').click();
  await expect(viewer.locator('[data-hwp-format="bold"]')).toHaveAttribute("aria-pressed", "true");
  await expect(viewer.locator("[data-hwp-inplace-editor]")).not.toHaveAttribute("data-focused");
  await expect
    .poll(() => inplaceInput.evaluate((el) => getComputedStyle(el).color))
    .toBe("rgba(0, 0, 0, 0)");

  // Switch to Paragraph tool, verify line-spacing select wrapper/label align with buttons, insert a paragraph.
  await viewer.locator('[data-hwp-tool="paragraph"]').click();
  const paraMetrics = await viewer.evaluate((el: VellumViewerElement) => {
    const wrap = el.shadowRoot?.querySelector(".hwp-options .hwp-select-wrap");
    const label = el.shadowRoot?.querySelector(".hwp-options .hwp-select-label");
    const btn = el.shadowRoot?.querySelector('[data-hwp-align="center"]');
    const rect = (node: Element | null | undefined) => {
      const r = node?.getBoundingClientRect();
      return r ? { h: r.height, cy: r.top + r.height / 2 } : null;
    };
    return { wrap: rect(wrap), label: rect(label), btn: rect(btn) };
  });
  expect(paraMetrics.wrap).toBeTruthy();
  expect(paraMetrics.label).toBeTruthy();
  expect(paraMetrics.btn).toBeTruthy();
  if (paraMetrics.wrap && paraMetrics.label && paraMetrics.btn) {
    expect(Math.abs(paraMetrics.wrap.h - paraMetrics.btn.h)).toBeLessThanOrEqual(1);
    expect(Math.abs(paraMetrics.label.cy - paraMetrics.btn.cy)).toBeLessThanOrEqual(1);
  }
  await viewer.locator('[data-hwp-align="center"]').click();
  await expect(viewer.locator('[data-hwp-align="center"]')).toHaveAttribute("aria-pressed", "true");
  await viewer.locator('[data-action="hwp-insert-para"]').click();
  const paraSelect = viewer.locator('[data-filter="hwp-para"]').first();
  await expect(paraSelect).toBeAttached();

  // Click Paragraph 2 hit region on canvas, type to auto-commit, undo, and verify scrollTop stays 0.
  await viewer.locator('[data-hwp-para-hit="1"]').click();
  await expect(inplaceInput).toHaveValue("");
  await inplaceInput.fill("두 번째 문단 동기화 테스트");
  await expect
    .poll(async () =>
      viewer.evaluate(async (el: VellumViewerElement) => {
        return (await el.getEngine().getPageText(0)).fullText;
      }),
    )
    .toContain("두 번째 문단 동기화 테스트");
  await expect
    .poll(() =>
      viewer.evaluate(
        (el: VellumViewerElement) =>
          el.shadowRoot?.querySelector<HTMLElement>(".viewport")?.scrollTop ?? -1,
      ),
    )
    .toBe(0);
  await expect(viewer.locator('[data-action="hwp-undo"]')).toBeEnabled();
  await viewer.locator('[data-action="hwp-undo"]').click();
  await expect(inplaceInput).toHaveValue("");
  await expect
    .poll(() =>
      viewer.evaluate(
        (el: VellumViewerElement) =>
          el.shadowRoot?.querySelector<HTMLElement>(".viewport")?.scrollTop ?? -1,
      ),
    )
    .toBe(0);
  await paraSelect.selectOption("0");
  await expect(inplaceInput).toHaveValue(updatedText);

  // Verify Shift+Enter inserts a soft newline and auto-grows textarea height.
  await viewer.locator('[data-hwp-para-hit="1"]').click();
  await expect(inplaceInput).toHaveValue("");
  const singleLineHeight = await inplaceInput.evaluate((el) => el.getBoundingClientRect().height);
  await inplaceInput.click();
  await page.keyboard.type("첫줄");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("둘째줄");
  await expect(inplaceInput).toHaveValue("첫줄\n둘째줄");
  const twoLineHeight = await inplaceInput.evaluate((el) => el.getBoundingClientRect().height);
  expect(twoLineHeight).toBeGreaterThan(singleLineHeight);
  await expect
    .poll(async () =>
      viewer.evaluate(async (el: VellumViewerElement) => {
        return (await el.getEngine().getPageText(0)).fullText;
      }),
    )
    .toContain("둘째줄");

  // Verify plain Enter creates a new paragraph and moves the in-place editor to paraIndex 2.
  await page.keyboard.press("Enter");
  await expect(viewer.locator("[data-hwp-inplace-editor]")).toHaveAttribute("data-para-index", "2");
  await viewer.locator('[data-action="hwp-undo"]').click();
  await viewer.locator('[data-action="hwp-undo"]').click();
  await paraSelect.selectOption("0");
  await expect(inplaceInput).toHaveValue(updatedText);

  // Switch to Table tool, insert a 2x2 table, verify target selector + row/col add/delete.
  await viewer.locator('[data-hwp-tool="table"]').click();
  await viewer.locator("[data-hwp-table-rows]").fill("2");
  await viewer.locator("[data-hwp-table-cols]").fill("2");
  await viewer.locator('[data-action="hwp-insert-table"]').click();
  await expect(viewer.locator('[data-filter="hwp-table"]')).toBeAttached();
  await viewer.locator('[data-action="hwp-insert-row"]').click();
  await viewer.locator('[data-action="hwp-insert-col"]').click();
  await viewer.locator('[data-action="hwp-delete-row"]').click();
  await viewer.locator('[data-action="hwp-delete-col"]').click();

  // Switch to Image tool, upload a real PNG, verify it visibly paints pine-green pixels on canvas.
  await viewer.locator('[data-hwp-tool="image"]').click();
  const insertImageBtn = viewer.locator('[data-action="hwp-insert-image"]');
  await expect(insertImageBtn).toBeDisabled();
  await viewer.locator('[data-hwp-image-group] input[type="file"]').setInputFiles({
    name: "badge.png",
    mimeType: "image/png",
    buffer: createTestPng(),
  });
  await expect(viewer.locator(".hwp-options .hwp-chip")).toHaveText("badge.png");
  await expect(insertImageBtn).toBeEnabled();
  await insertImageBtn.click();
  await expect
    .poll(async () =>
      viewer.evaluate((el: VellumViewerElement) => {
        const canvas = el.shadowRoot?.querySelector<HTMLCanvasElement>(".page-slot canvas");
        const ctx =
          canvas && canvas.width > 0 && canvas.height > 0 ? canvas.getContext("2d") : null;
        if (!ctx || !canvas) return 0;
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const matches = (offset: number) =>
          (data[offset + 3] ?? 0) > 200 &&
          (data[offset] ?? 0) < 30 &&
          (data[offset + 1] ?? 0) > 85 &&
          (data[offset + 1] ?? 0) < 130 &&
          (data[offset + 2] ?? 0) > 65 &&
          (data[offset + 2] ?? 0) < 105;
        let greenCount = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (matches(i)) greenCount += 1;
        }
        return greenCount;
      }),
    )
    .toBeGreaterThan(500);
  const cornerGreenCount = await viewer.evaluate((el: VellumViewerElement) => {
    const canvas = el.shadowRoot?.querySelector<HTMLCanvasElement>(".page-slot canvas");
    const ctx = canvas && canvas.width > 0 && canvas.height > 0 ? canvas.getContext("2d") : null;
    if (!ctx || !canvas) return -1;
    const { data } = ctx.getImageData(
      0,
      0,
      Math.min(40, canvas.width),
      Math.min(40, canvas.height),
    );
    const matches = (offset: number) =>
      (data[offset + 3] ?? 0) > 200 &&
      (data[offset] ?? 0) < 30 &&
      (data[offset + 1] ?? 0) > 85 &&
      (data[offset + 1] ?? 0) < 130 &&
      (data[offset + 2] ?? 0) > 65 &&
      (data[offset + 2] ?? 0) < 105;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (matches(i)) count += 1;
    }
    return count;
  });
  expect(cornerGreenCount, "image should render inline, not at paper (0, 0)").toBe(0);

  // Resize, delete, and undo-restore the inserted image via snapshot history.
  const countGreen = () =>
    viewer.evaluate((el: VellumViewerElement) => {
      const canvas = el.shadowRoot?.querySelector<HTMLCanvasElement>(".page-slot canvas");
      const ctx = canvas && canvas.width > 0 && canvas.height > 0 ? canvas.getContext("2d") : null;
      if (!ctx || !canvas) return 0;
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const hit = (o: number) =>
        (data[o + 3] ?? 0) > 200 &&
        (data[o] ?? 0) < 30 &&
        (data[o + 1] ?? 0) > 85 &&
        (data[o + 1] ?? 0) < 130 &&
        (data[o + 2] ?? 0) > 65 &&
        (data[o + 2] ?? 0) < 105;
      let total = 0;
      for (let i = 0; i < data.length; i += 4) if (hit(i)) total += 1;
      return total;
    });
  await expect(viewer.locator('[data-filter="hwp-picture"]')).toBeAttached();
  await viewer.locator("[data-hwp-image-width]").fill("200");
  await viewer.locator("[data-hwp-image-height]").fill("120");
  await viewer.locator('[data-action="hwp-resize-image"]').click();
  await expect(viewer.locator("[data-hwp-banners] .hwp-banner.success")).toBeVisible();
  await viewer.locator('[data-action="hwp-delete-image"]').click();
  await expect.poll(countGreen).toBe(0);
  await expect(viewer.locator('[data-action="hwp-undo"]')).toBeEnabled();
  await viewer.locator('[data-action="hwp-undo"]').click();
  await expect.poll(countGreen).toBeGreaterThan(500);
  await expect(viewer.locator('[data-action="hwp-redo"]')).toBeEnabled();

  // Switch to Memo tool, check disabled-when-empty guard, success banner, and localized overlap error.
  await viewer.locator('[data-hwp-tool="memo"]').click();
  const insertMemoBtn = viewer.locator('[data-action="hwp-insert-memo"]');
  await expect(insertMemoBtn).toBeDisabled();
  await viewer.locator("[data-hwp-memo-author]").fill("검토자");
  await viewer.locator("[data-hwp-memo-text]").fill("표 제목 확인 필요");
  await expect(insertMemoBtn).toBeEnabled();
  await insertMemoBtn.click();
  await expect(viewer.locator("[data-hwp-banners] .hwp-banner.success")).toBeVisible();
  await expect(viewer.locator("[data-hwp-memo-text]")).toHaveValue("");
  await viewer.locator("[data-hwp-memo-text]").fill("중복 메모 시도");
  await insertMemoBtn.click();
  const memoErr = viewer.locator("[data-hwp-banners] .hwp-banner.error");
  await expect(memoErr).toBeVisible();
  const memoErrText = (await memoErr.textContent()) ?? "";
  expect(memoErrText).toMatch(/already exists|이미 메모가 있습니다/);
  expect(memoErrText).not.toContain("{");
  expect(memoErrText).not.toContain("memo_overlap");

  // Edit and delete memo via memo management strip, then verify re-adding succeeds.
  const memoList = viewer.locator("[data-hwp-memo-list]");
  await expect(memoList).toBeVisible();
  const memoRow = memoList.locator("[data-hwp-memo-item]").first();
  await memoRow.locator(".hwp-memo-edit-input").fill("수정된 메모 내용");
  await memoRow.locator('[data-action="hwp-update-memo"]').click();
  await expect(viewer.locator("[data-hwp-banners] .hwp-banner.success")).toBeVisible();
  await expect(memoRow.locator(".hwp-memo-edit-input")).toHaveValue("수정된 메모 내용");
  await memoRow.locator('[data-action="hwp-delete-memo"]').click();
  await expect(memoList).toHaveCount(0);
  await viewer.locator("[data-hwp-memo-text]").fill("삭제 후 재등록 메모");
  await insertMemoBtn.click();
  await expect(memoList.locator("[data-hwp-memo-item]")).toHaveCount(1);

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

  // Export encrypted HWPX, verify dirty flag clears, then reopen via password modal.
  await viewer.locator('[data-hwp-export-format="hwpx"]').click();
  await viewer.locator('input[name="hwpExportPassword"]').fill("test1234");
  await viewer.locator('input[name="hwpExportConfirm"]').fill("test1234");
  const encDownloadPromise = page.waitForEvent("download");
  await viewer.locator('[data-action="hwp-run-export"]').click();
  const encDownload = await encDownloadPromise;
  const encPath = await encDownload.path();
  expect(encPath).toBeTruthy();
  const encBytes = await readFile(encPath as string);
  await expect(viewer.locator('input[name="hwpExportPassword"]')).toHaveValue("");
  await expect
    .poll(() => viewer.evaluate((el: VellumViewerElement) => el.getEngine().isDocumentDirty()))
    .toBe(false);

  // Reopen the encrypted HWPX directly without triggering an unsaved-changes confirmation.
  await viewer.locator("#file-picker").setInputFiles({
    name: "encrypted-roundtrip.hwpx",
    mimeType: "application/haansofthwpx",
    buffer: encBytes,
  });
  const pwModal = viewer.locator("vellum-password-modal");
  await expect(pwModal).toBeVisible();
  await pwModal.locator('input[type="password"]').fill("test1234");
  await pwModal.locator('button[data-pwd-action="submit"]').click();
  await expect(viewer.locator(".page-slot canvas").first()).toBeVisible();
  await expect
    .poll(async () =>
      viewer.evaluate(async (el: VellumViewerElement) => {
        return (await el.getEngine().getPageText(0)).fullText;
      }),
    )
    .toContain(updatedText);

  // Open Comments sidebar tab and verify both review filter selects vertically center their labels.
  await viewer.locator("button.sidebar-tab").nth(2).click();
  const reviewMetrics = await viewer.evaluate((el: VellumViewerElement) =>
    ["type", "status"].map((filter) => {
      const sel = el.shadowRoot?.querySelector<HTMLSelectElement>(
        `.review-select[data-filter="${filter}"]`,
      );
      const wrap = sel?.closest(".review-select-wrap");
      const label = wrap?.querySelector(".hwp-select-label");
      const wr = wrap?.getBoundingClientRect();
      const lr = label?.getBoundingClientRect();
      return wr && lr
        ? { filter, diff: Math.abs(wr.top + wr.height / 2 - (lr.top + lr.height / 2)) }
        : null;
    }),
  );
  for (const metric of reviewMetrics) {
    expect(metric).toBeTruthy();
    if (metric)
      expect(metric.diff, `${metric.filter} label vertical center`).toBeLessThanOrEqual(1);
  }

  expect(errors, `unexpected browser errors: ${errors.join("\n")}`).toEqual([]);
});
