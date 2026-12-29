import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { annotate } from "../more-menu";
import { replaceDocument } from "./replace-document";
import { openTextSample } from "./text-selection";

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

async function drawHighlightOver(viewer: Locator, control: Locator, coverage = 1) {
  const page = viewer.page();
  await annotate(viewer);
  await viewer.locator('button[data-tool="highlight"]').click();
  await control.scrollIntoViewIfNeeded();
  const box = await control.boundingBox();
  if (!box) throw new Error("Missing underlying PDF control");
  await page.mouse.move(box.x - 2, box.y - 2);
  await page.mouse.down();
  try {
    await page.mouse.move(box.x + box.width * coverage + 2, box.y + box.height + 2, { steps: 10 });
  } finally {
    await page.mouse.up();
  }

  const first = viewer.locator('.page-slot[data-page="0"]');
  const mark = first.locator('.annot-item[data-annot-type="highlight"]');
  await expect(mark).toBeVisible();
  await expect(viewer.locator('button[data-tool="select"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(mark).not.toHaveClass(/\bselected\b/);
  await expect(first.locator(".text-layer span").first()).toBeVisible();
  await expect(control).toBeVisible();
  return mark;
}

async function clickCoveredControl(viewer: Locator, control: Locator, mark: Locator) {
  // Click the PDF control's center by coordinates, letting the browser determine the actual target.
  const current = await control.boundingBox();
  if (!current) throw new Error("PDF control disappeared after drawing");
  await viewer.page().mouse.click(current.x + current.width / 2, current.y + current.height / 2);
  await expect(mark).toHaveClass(/\bselected\b/);
  await annotate(viewer);
  await expect(viewer.locator('button[data-action="delete"]')).toBeEnabled();
}

async function selectHighlightOver(viewer: Locator, control: Locator) {
  const mark = await drawHighlightOver(viewer, control);
  await clickCoveredControl(viewer, control, mark);
}

test("a highlight over an internal link prevents page navigation (#1719)", async ({ page }) => {
  const viewer = await openTextSample(page, "links-sample.pdf");
  const link = viewer.locator('.link-layer button[data-dest-page="1"]');
  const number = viewer.locator(".page-input");
  await link.click();
  await expect(number).toHaveValue("2");
  // The page number changes before the smooth scroll. Confirm that we left
  // page 1 so a scrollTop of zero below cannot match the initial position.
  await expect(viewer.locator('.page-slot[data-page="1"]')).toBeInViewport({ ratio: 0.5 });
  await number.fill("1");
  await number.press("Enter");
  await expect(number).toHaveValue("1");
  // The link must stay under the pointer throughout the drag.
  await expect(viewer.locator(".viewport")).toHaveJSProperty("scrollTop", 0);
  await selectHighlightOver(viewer, link);
  await expect(number).toHaveValue("1");
  expect(
    await viewer.evaluate((el) => (el as VellumViewerElement).getEngine().getState().currentPage),
  ).toBe(1);
});

test("a highlight over an external link suppresses link activation (#1719)", async ({
  page,
  context,
}) => {
  await context.route("https://example.com/**", (route) => route.abort());
  const viewer = await openTextSample(page, "links-sample.pdf");
  const link = viewer.locator('.link-layer a[href="https://example.com"]');
  const activations = await viewer.evaluateHandle((host) => {
    const state = { count: 0 };
    host.addEventListener("vellum-external-link", (event) => {
      event.preventDefault();
      state.count++;
    });
    return state;
  });
  await link.click();
  expect(await activations.jsonValue()).toEqual({ count: 1 });
  await selectHighlightOver(viewer, link);
  expect(await activations.jsonValue()).toEqual({ count: 1 });
  expect(context.pages()).toHaveLength(1);
  await activations.dispose();
});

async function agreementValue(viewer: Locator) {
  return viewer.evaluate(async (el) => {
    const fields = await (el as VellumViewerElement).getEngine().getFormFields(0);
    return fields.find((field) => field.name === "agree_terms")?.checked;
  });
}

test("a highlight over an AcroForm checkbox leaves its checked value intact (#1719)", async ({
  page,
}) => {
  const viewer = await openTextSample(page, "acroform-sample.pdf");
  const agreement = viewer.locator('.form-layer input[data-field-name="agree_terms"]');
  await expect(agreement).not.toBeChecked();
  await agreement.click();
  await expect(agreement).toBeChecked();
  await expect.poll(() => agreementValue(viewer)).toBe(true);
  await selectHighlightOver(viewer, agreement);
  await expect(agreement).toBeChecked();
  expect(await agreementValue(viewer)).toBe(true);
});

for (const sample of [
  { file: "links-sample.pdf", selector: '.link-layer button[data-dest-page="1"]' },
  { file: "acroform-sample.pdf", selector: '.form-layer input[data-field-name="agree_terms"]' },
]) {
  test(`clicking markup over a control in ${sample.file} redirects Escape and Delete from another viewer (#1719)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 2000, height: 980 });
    await page.goto("/?diagnostics=1");
    const viewer = page.locator('section[data-locale="ko"] vellum-viewer');
    const other = page.locator('section[data-locale="en"] vellum-viewer');
    await replaceDocument(viewer, path.resolve("tests/fixtures", sample.file));
    await replaceDocument(other, path.resolve("tests/fixtures/korean-sample.pdf"));
    const control = viewer.locator(sample.selector);
    const mark = await drawHighlightOver(viewer, control);
    await other.locator('[data-action="toggle-search"]').click();
    const input = other.getByRole("search").getByRole("textbox");
    await input.fill("Vellum");

    for (const key of ["Escape", "Delete"]) {
      // If focus stays here, Escape would close the search and Delete would clear its value.
      await input.focus();
      await input.selectText();
      await expect(input).toBeFocused();
      await clickCoveredControl(viewer, control, mark);
      await expect(input).not.toBeFocused();
      await page.keyboard.press(key);
      if (key === "Escape") {
        await expect(mark).toBeVisible();
        await expect(mark).not.toHaveClass(/\bselected\b/);
      } else {
        await expect(mark).toHaveCount(0);
      }
      await expect(input).toBeVisible();
      await expect(input).toHaveValue("Vellum");
      await expect(viewer.locator(".page-input")).toHaveValue("1");
      if (sample.file === "acroform-sample.pdf") {
        await expect(control).not.toBeChecked();
        expect(await agreementValue(viewer)).toBe(false);
      }
    }
  });
}

test("a press on markup released over the uncovered half of the same link does not navigate (#1719)", async ({
  page,
}) => {
  const viewer = await openTextSample(page, "links-sample.pdf");
  const link = viewer.locator('.link-layer button[data-dest-page="1"]');
  const mark = await drawHighlightOver(viewer, link, 0.5);
  const box = await link.boundingBox();
  const covered = await mark.boundingBox();
  if (!box || !covered) throw new Error("Missing partially covered link");
  const from = box.x + box.width * 0.25;
  const to = box.x + box.width * 0.75;
  const y = box.y + box.height / 2;
  expect(from).toBeGreaterThan(covered.x);
  expect(from).toBeLessThan(covered.x + covered.width);
  expect(to).toBeGreaterThan(covered.x + covered.width);
  expect(y).toBeGreaterThan(covered.y);
  expect(y).toBeLessThan(covered.y + covered.height);

  const number = viewer.locator(".page-input");
  const activations = await link.evaluateHandle((button) => {
    const observed = { count: 0 };
    button.addEventListener("click", () => observed.count++);
    return observed;
  });
  await page.mouse.move(from, y);
  await page.mouse.down();
  try {
    await page.mouse.move(to, y, { steps: 8 });
  } finally {
    await page.mouse.up();
  }
  expect(await activations.jsonValue()).toEqual({ count: 0 });
  await expect(number).toHaveValue("1");
  await expect(mark).not.toHaveClass(/\bselected\b/);
  // A new click entirely in the exposed portion should still activate the link.
  await page.mouse.click(to, y);
  await expect(number).toHaveValue("2");
  expect(await activations.jsonValue()).toEqual({ count: 1 });
  await activations.dispose();
});
