import path from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "./replace-document";

export async function openTextSample(page: Page, file: string) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, path.resolve("tests/fixtures", file));
  const first = viewer.locator('.page-slot[data-page="0"]');
  await expect(first.locator(".text-layer span").first()).toBeVisible({ timeout: 15_000 });
  return viewer;
}

export async function locateTextSpan(viewer: Locator, text: string) {
  const slot = viewer.locator('.page-slot[data-page="0"]');
  const span = slot.locator(".text-layer > span").filter({ hasText: text });
  await expect(span).toHaveText(text);
  await span.scrollIntoViewIfNeeded();
  const rect = await viewer.evaluate(async (el, value) => {
    const content = await (el as VellumViewerElement).getEngine().getPageText(0);
    const match = content.spans.find((item) => item.text === value);
    if (!match) throw new Error("Missing sample text in the SDK");
    return match.rect;
  }, text);
  const canvas = await slot.locator("canvas").boundingBox();
  if (!canvas) throw new Error("Missing visible page canvas");
  return { span, rect, canvas };
}

// Read a glyph position without creating or changing the browser selection.
export function lastWordBox(span: Locator, word: string) {
  return span.evaluate((el, value) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? "";
      if (!text.endsWith(value)) continue;
      const range = document.createRange();
      range.setStart(node, text.length - value.length);
      range.setEnd(node, text.length);
      const { left, top, right, bottom } = range.getBoundingClientRect();
      return { left, top, right, bottom };
    }
    throw new Error("Missing final word in the selection layer");
  }, word);
}

type Point = { x: number; y: number };

export async function dragText(page: Page, start: Point, end: Point) {
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  try {
    await page.mouse.move(end.x, end.y, { steps: 12 });
  } finally {
    await page.mouse.up();
  }
  return page.evaluate(() => window.getSelection()?.toString());
}
