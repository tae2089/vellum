import type { Page } from "@playwright/test";

/** Where each word's text span starts on page 1, as fractions of the page. */
export async function wordPositions(p: Page, words: string[]) {
  const page = p.locator('.page-slot[data-page="0"]');
  const outer = await page.boundingBox();
  const positions: { left: number; top: number; width: number }[] = [];
  for (const word of words) {
    const inner = await page.locator(".text-layer span", { hasText: word }).first().boundingBox();
    if (!outer || !inner) throw new Error(`${word} is not visible`);
    positions.push({
      left: (inner.x - outer.x) / outer.width,
      top: (inner.y - outer.y) / outer.height,
      width: inner.width / outer.width,
    });
  }
  return positions;
}
