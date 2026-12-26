import { expect, type Locator, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { dragText, lastWordBox, openTextSample } from "./text-selection";
import { copySelection } from "./text-selection-copy";

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

const pdfTitle = "Vellum 한글 PDF 렌더링 테스트";
const pdfBody = "다람쥐 헌 쳇바퀴에 타고파 (1페이지)";
const pdfLastLine = "Rust + PDFium Dual-WASM Dedicated Web Worker E2E 픽스처";
const docxTitle = "Vellum DOCX 기술 보고서";

const samples = [
  {
    name: "PDF title and part of the next line",
    file: "korean-sample.pdf",
    first: pdfTitle,
    last: pdfBody,
    unselectedSuffix: "에 타고파 (1페이지)",
    expected: `${pdfTitle}\n다람쥐 헌 쳇바퀴`,
  },
  {
    name: "all three PDF lines",
    file: "korean-sample.pdf",
    first: pdfTitle,
    last: pdfLastLine,
    expected: `${pdfTitle}\n${pdfBody}\n${pdfLastLine}`,
  },
  {
    name: "DOCX title and part of a styled paragraph",
    file: "rich-korean-sample.docx",
    first: docxTitle,
    last: "굵게/하이라이트",
    unselectedSuffix: "라이트",
    // Two adjacent runs on the same line must stay together.
    expected: `${docxTitle}\n이 문서는 굵게/하이`,
  },
  {
    name: "two rows and three columns of XLSX cells",
    file: "korean-sample.xlsx",
    first: "웹 뷰어 라이선스",
    last: "880",
    expected: "웹 뷰어 라이선스\t1200\t1320\n기술 지원\t800\t880",
  },
];

async function dragPoints(viewer: Locator, sample: (typeof samples)[number]) {
  const layer = viewer.locator('.page-slot[data-page="0"] .text-layer');
  const first = layer.getByText(sample.first, { exact: true });
  const last = layer.getByText(sample.last, { exact: true });
  await last.scrollIntoViewIfNeeded();
  const start = await first.boundingBox();
  const end = await last.boundingBox();
  if (!start || !end) throw new Error("Missing text selection endpoints");
  // Use the actual glyph boundary for partial runs. A spreadsheet cell can be wider than its text.
  const glyphs = await lastWordBox(last, sample.unselectedSuffix ?? sample.last);
  const endX = sample.unselectedSuffix
    ? glyphs.left
    : Math.min(glyphs.right, end.x + end.width) - 2;
  return {
    from: { x: start.x + 2, y: start.y + start.height / 2 },
    to: { x: endX, y: end.y + end.height / 2 },
  };
}

async function readCopyEvent(viewer: Locator) {
  return viewer
    .locator(".viewport .text-layer span")
    .first()
    .evaluate((span) => {
      const event = new ClipboardEvent("copy", {
        clipboardData: new DataTransfer(),
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      span.dispatchEvent(event);
      return {
        handled: event.defaultPrevented,
        text: event.clipboardData?.getData("text/plain").replaceAll("\r\n", "\n"),
      };
    });
}

for (const sample of samples) {
  test(`copy preserves separators across ${sample.name} in both directions (#1718)`, async ({
    page,
    browserName,
  }) => {
    const viewer = await openTextSample(page, sample.file);
    const checkClipboard =
      browserName === "chromium" &&
      (await page.evaluate(() => navigator.userAgent.includes("HeadlessChrome/")));
    for (const reverse of [false, true]) {
      await test.step(reverse ? "Drag backwards" : "Drag forwards", async () => {
        const { from, to } = await dragPoints(viewer, sample);
        const selection = await dragText(page, reverse ? to : from, reverse ? from : to);
        expect(selection?.trim()).toBeTruthy();
        expect(await readCopyEvent(viewer)).toEqual({ handled: true, text: sample.expected });
        if (checkClipboard) {
          expect((await copySelection(page)).replaceAll("\r\n", "\n")).toBe(sample.expected);
        }
      });
    }
  });
}

test("the page copy handler leaves PDF form controls alone (#1718)", async ({ page }) => {
  const viewer = await openTextSample(page, "acroform-sample.pdf");
  const field = viewer.locator('input[data-field-name="applicant_name"]');
  await field.fill("Form text");
  await field.selectText();
  const result = await field.evaluate((input) => {
    const event = new ClipboardEvent("copy", {
      clipboardData: new DataTransfer(),
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    input.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(result).toBe(false);
});

test("turning off selection blocks a previous text range from reaching the clipboard (#1718)", async ({
  page,
}) => {
  const viewer = await openTextSample(page, samples[0].file);
  const { from, to } = await dragPoints(viewer, samples[0]);
  await dragText(page, from, to);
  expect((await readCopyEvent(viewer)).text).toBe(samples[0].expected);
  await viewer.evaluate(async (host) => {
    const el = host as VellumViewerElement;
    el.disableTextSelection = true;
    await el.updateComplete;
  });
  expect(await readCopyEvent(viewer)).toEqual({ handled: true, text: "" });
});
