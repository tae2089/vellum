import { expect, type Locator, test } from "@playwright/test";
import { dragText, lastWordBox, locateTextSpan, openTextSample } from "./text-selection";
import { copySelection } from "./text-selection-copy";

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

const angles = [90, 180, 270] as const;
type Angle = (typeof angles)[number];
type Box = { x: number; y: number; width: number; height: number };

// Project an unrotated SDK point onto the displayed bitmap independently of the text layer.
function project(box: Box, angle: Angle, u: number, v: number) {
  const { x, y, width, height } = box;
  switch (angle) {
    case 90:
      return { x: x + (1 - v) * width, y: y + u * height };
    case 180:
      return { x: x + (1 - u) * width, y: y + (1 - v) * height };
    case 270:
      return { x: x + v * width, y: y + (1 - u) * height };
  }
}

async function rotate(viewer: Locator, angle: Angle, original: Box) {
  const slot = viewer.locator('.page-slot[data-page="0"]');
  await viewer.getByRole("button", { name: "Rotate", exact: true }).click();
  await expect(slot.locator(".text-layer")).toHaveAttribute("data-rotation", String(angle));
  // The bitmap can finish resizing after the overlay has rotated.
  const canvas = slot.locator("canvas");
  const width = angle === 180 ? original.width : original.height;
  const height = angle === 180 ? original.height : original.width;
  await expect
    .poll(async () => {
      const box = await canvas.boundingBox();
      return box ? Math.max(Math.abs(box.width - width), Math.abs(box.height - height)) : Infinity;
    })
    .toBeLessThanOrEqual(1);
  return canvas;
}

for (const { file, title } of [
  { file: "korean-sample.pdf", title: "Vellum 한글 PDF 렌더링 테스트" },
  { file: "rich-korean-sample.docx", title: "Vellum DOCX 기술 보고서" },
]) {
  test(`rotated ${file} selects the first half and the complete title in reading order (#1715)`, async ({
    page,
    browserName,
  }) => {
    const viewer = await openTextSample(page, file);
    const checkCopy =
      browserName === "chromium" &&
      (await page.evaluate(() => navigator.userAgent.includes("HeadlessChrome/")));
    const { span, rect, canvas: original } = await locateTextSpan(viewer, title);
    const prefix = title.slice(0, Math.ceil(title.length / 2));
    // Mixed Latin and Korean glyphs have different advances. Measure the boundary once at 0°.
    const suffix = await lastWordBox(span, title.slice(prefix.length));
    const boundary = (suffix.left - original.x) / original.width;
    // Stay inside the first and last glyphs after device-pixel rounding on inverted axes.
    const start = rect.left + 2 / original.width;
    const end = rect.left + rect.width - 2 / original.width;
    const middle = rect.top + rect.height / 2;
    expect(boundary).toBeGreaterThan(start);
    expect(boundary).toBeLessThan(end);

    for (const angle of angles) {
      await test.step(`Rotate to ${angle}° and drag along the printed line`, async () => {
        const canvas = await rotate(viewer, angle, original);
        for (const [until, expected] of [
          [boundary, prefix],
          [end, title],
        ] as const) {
          // At 180° the title is near the bottom. Scrolling changes the page's screen origin.
          await span.scrollIntoViewIfNeeded();
          const box = await canvas.boundingBox();
          if (!box) throw new Error("Missing rotated canvas");
          const first = project(box, angle, rect.left, rect.top);
          const last = project(box, angle, rect.left + rect.width, rect.top + rect.height);
          const bounds = await span.boundingBox();
          if (!bounds) throw new Error("Missing rotated title");
          expect(Math.abs(bounds.x - Math.min(first.x, last.x))).toBeLessThan(1);
          expect(Math.abs(bounds.y - Math.min(first.y, last.y))).toBeLessThan(1);
          expect(Math.abs(bounds.width - Math.abs(first.x - last.x))).toBeLessThan(1);
          expect(Math.abs(bounds.height - Math.abs(first.y - last.y))).toBeLessThan(1);
          const from = project(box, angle, start, middle);
          const to = project(box, angle, until, middle);
          expect(await dragText(page, from, to)).toBe(expected);
          if (checkCopy) expect(await copySelection(page)).toBe(expected);
        }
      });
    }
  });
}
