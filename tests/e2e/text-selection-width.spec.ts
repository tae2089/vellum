import { expect, type Locator, test } from "@playwright/test";
import { dragText, lastWordBox, locateTextSpan, openTextSample } from "./text-selection";

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

async function expectSpanWidth(viewer: Locator, text: string) {
  await expect(viewer.locator(".viewer-dock").getByText("100%", { exact: true })).toBeVisible();
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toHaveAttribute(
    "data-rotation",
    "0",
  );
  const { span, rect, canvas } = await locateTextSpan(viewer, text);
  // Use the SDK's page rectangle, independent of the CSS transform on the text.
  const left = canvas.x + rect.left * canvas.width;
  const width = rect.width * canvas.width;
  const right = left + width;
  const y = canvas.y + (rect.top + rect.height / 2) * canvas.height;
  const box = await span.evaluate((el) => {
    const { left, right, width } = el.getBoundingClientRect();
    return { left, right, width };
  });
  expect(width).toBeGreaterThan(0);
  const target = { left, right, width };
  for (const key of ["left", "right", "width"] as const) {
    expect(
      Math.abs(box[key] - target[key]),
      `${text}: ${key} ${box[key]} vs ${target[key]}`,
    ).toBeLessThanOrEqual(1);
  }
  return { span, left, right, y };
}

for (const { file, title, word } of [
  { file: "korean-sample.pdf", title: "Vellum 한글 PDF 렌더링 테스트", word: "테스트" },
  { file: "rich-korean-sample.docx", title: "Vellum DOCX 기술 보고서", word: "보고서" },
]) {
  test(`dragging to the printed end selects the title or just its last word in ${file} (#1716)`, async ({
    page,
  }) => {
    const viewer = await openTextSample(page, file);
    const { span, left, right, y } = await expectSpanWidth(viewer, title);
    const end = { x: right - 1, y };
    expect(await dragText(page, { x: left + 1, y }, end)).toBe(title);
    const last = await lastWordBox(span, word);
    expect(await dragText(page, { x: last.left + 1, y }, end)).toBe(word);
  });
}

test("XLSX number selection boxes stay within their cells at 100% (#1716)", async ({ page }) => {
  const viewer = await openTextSample(page, "korean-sample.xlsx");
  for (const number of ["1200", "800"]) {
    // The SDK reports the whole cell for a number, which is drawn right-aligned inside it.
    const { span, rect, canvas } = await locateTextSpan(viewer, number);
    const left = canvas.x + rect.left * canvas.width;
    const right = left + rect.width * canvas.width;
    const box = await span.boundingBox();
    if (!box) throw new Error(`Missing selection box for ${number}`);
    expect(box.width).toBeGreaterThan(0);
    expect(box.x).toBeGreaterThan((left + right) / 2);
    expect(box.x + box.width).toBeLessThanOrEqual(right + 1);
  }
});
