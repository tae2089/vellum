import { expect, type Locator, type Page, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { dragText, locateTextSpan, openTextSample } from "./text-selection";
import { copySelection } from "./text-selection-copy";

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

const title = "Vellum 한글 PDF 렌더링 테스트";
const tools = ["highlight", "underline", "strikeOut"] as const;

async function drawMarkup(page: Page, viewer: Locator, tool: (typeof tools)[number]) {
  await annotate(viewer);
  await viewer.locator(`button[data-tool="${tool}"]`).click();
  const { rect, canvas } = await locateTextSpan(viewer, title);
  const left = canvas.x + rect.left * canvas.width;
  const top = canvas.y + rect.top * canvas.height;
  const right = left + rect.width * canvas.width;
  const bottom = top + rect.height * canvas.height;
  // Cover both ends so a text drag starts and finishes inside the same annotation.
  await page.mouse.move(left - 2, top);
  await page.mouse.down();
  try {
    await page.mouse.move(right + 2, bottom, { steps: 10 });
  } finally {
    await page.mouse.up();
  }
  const mark = viewer.locator(`.page-slot[data-page="0"] .annot-item[data-annot-type="${tool}"]`);
  await expect(mark).toBeVisible();
  await expect(viewer.locator('button[data-tool="select"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  const y = (top + bottom) / 2;
  const start = { x: left + 2, y };
  const end = { x: right - 2, y };
  const box = await mark.boundingBox();
  if (!box) throw new Error("Missing text markup");
  expect(box.x).toBeLessThan(start.x);
  expect(box.x + box.width).toBeGreaterThan(end.x);
  expect(box.y).toBeLessThan(y);
  expect(box.y + box.height).toBeGreaterThan(y);
  return { mark, start, end };
}

for (const tool of tools) {
  test(`dragging through a ${tool} selects the printed text while a click selects the markup (#1719)`, async ({
    page,
    browserName,
  }) => {
    const viewer = await openTextSample(page, "korean-sample.pdf");
    const { mark, start, end } = await drawMarkup(page, viewer, tool);
    await annotate(viewer);
    const remove = viewer.locator('button[data-action="delete"]');

    async function expectUnselected() {
      await expect(mark).not.toHaveClass(/\bselected\b/);
      await expect(remove).toHaveCount(0);
    }

    async function clickAndDeselect() {
      await page.mouse.click(start.x, start.y);
      await expect(mark).toHaveClass(/\bselected\b/);
      await expect(remove).toBeEnabled();
      await page.keyboard.press("Escape");
      await expectUnselected();
    }

    await clickAndDeselect();
    expect(await dragText(page, start, end)).toBe(title);
    await expectUnselected();
    if (
      browserName === "chromium" &&
      (await page.evaluate(() => navigator.userAgent.includes("HeadlessChrome/")))
    ) {
      expect(await copySelection(page)).toBe(title);
    }

    // Use the identical starting point after a drag to catch a stale click suppression flag.
    await clickAndDeselect();
    await expect(viewer.locator(".annotation-layer [data-annot-id]")).toHaveCount(1);
    await expect(mark).toBeVisible();
  });
}
