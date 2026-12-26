import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { replaceDocument } from "./replace-document";

async function openAnnotations(page: Page) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "annotation-key-repeat.pdf",
    mimeType: "application/pdf",
    buffer: buildTextPdf(1),
  });
  await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    for (const [id, x] of [
      ["first", 0.15],
      ["second", 0.55],
    ] as const) {
      await host.getEngine().addAnnotation({
        id,
        pageIndex: 0,
        rect: { x, y: 0.24, width: 0.24, height: 0.1 },
        color: { r: 37, g: 99, b: 235, a: 255 },
        author: null,
        createdAt: null,
        kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
      });
    }
    await host.syncAnnotations();
  });
  const first = viewer.locator('[data-annot-id="first"]');
  const second = viewer.locator('[data-annot-id="second"]');
  await first.click();
  await expect(first).toHaveClass(/\bselected\b/);
  return { viewer, first, second };
}

// Queue a read after the key events so a pending Worker deletion cannot escape the assertion.
async function expectAnnotationCount(viewer: Locator, expected: number) {
  const count = await viewer.evaluate(async (el) => {
    const annotations = await (el as VellumViewerElement).getEngine().listAnnotations();
    return annotations.length;
  });
  expect(count).toBe(expected);
  await expect(viewer.locator("[data-annot-id]")).toHaveCount(expected);
}

for (const key of ["Delete", "Backspace"]) {
  test(`holding ${key} across a selection change deletes once per physical press (#1252)`, async ({
    page,
  }) => {
    const { viewer, first, second } = await openAnnotations(page);
    await page.keyboard.down(key);
    try {
      await expect(first).toHaveCount(0);
      await page.keyboard.down(key);
      await expect(second).toBeVisible();
      await second.click();
      await expect(second).toHaveClass(/\bselected\b/);
      await page.keyboard.down(key);
      await page.keyboard.down(key);
      await expectAnnotationCount(viewer, 1);
      await expect(second).toHaveClass(/\bselected\b/);
    } finally {
      await page.keyboard.up(key);
    }
    await page.keyboard.press(key);
    await expect(second).toHaveCount(0);

    // Exactly two undo steps must restore both annotations, with no intervening repeat entry.
    const undo = viewer.locator('[data-action="undo"]');
    await undo.click();
    await expect(second).toBeVisible();
    await expect(first).toHaveCount(0);
    await undo.click();
    await expect(first).toBeVisible();
    await expectAnnotationCount(viewer, 2);
  });

  test(`${key} repeats edit text and preserve annotations in read-only mode (#1252)`, async ({
    page,
  }) => {
    const { viewer, first } = await openAnnotations(page);
    await viewer.locator(".toolbar").getByRole("button", { name: "Search" }).click();
    const input = viewer.getByRole("search").getByRole("textbox");
    await input.evaluate((el, backward) => {
      const field = el as HTMLInputElement;
      field.focus();
      field.value = "x".repeat(4);
      field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      const caret = backward ? field.value.length : 0;
      field.setSelectionRange(caret, caret);
    }, key === "Backspace");
    await page.keyboard.down(key);
    await page.keyboard.down(key);
    await page.keyboard.up(key);
    expect(await input.evaluate((el) => (el as HTMLInputElement).value.length)).toBe(2);
    await expectAnnotationCount(viewer, 2);
    await input.press("Escape");

    await viewer.evaluate((el) => el.setAttribute("read-only", ""));
    await first.click();
    await expect(first).toHaveClass(/\bselected\b/);
    await expect(viewer.locator('[data-action="delete"]')).toBeDisabled();
    await page.keyboard.down(key);
    await page.keyboard.down(key);
    await page.keyboard.up(key);
    await expectAnnotationCount(viewer, 2);
  });
}
