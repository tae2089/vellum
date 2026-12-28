import { expect, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

test("native selection follows the slant of a rotated XLSX cell #3401", async ({ page }, info) => {
  const styles =
    '<cellXfs><xf/><xf applyAlignment="1"><alignment horizontal="center" vertical="center" textRotation="45"/></xf></cellXfs>';
  const sheet =
    '<cols><col min="1" max="2" width="20"/></cols><sheetData><row r="1" ht="85" customHeight="1"><c r="A1" s="1" t="str"><v>검토 완료</v></c><c r="B1" t="str"><v>검토 완료</v></c></row></sheetData>';
  await openStyledSheet(page, styles, sheet);
  const phrases = page.locator(".text-layer").first().getByText("검토 완료", { exact: true });
  await expect(phrases).toHaveCount(2);
  for (const [i, phrase] of (await phrases.all()).entries()) {
    const glyphs = await phrase.evaluate((span) => {
      const node = [...span.childNodes].find((child) => child.nodeType === Node.TEXT_NODE);
      if (!node) throw new Error("missing text");
      const range = document.createRange();
      const glyph = (from: number) => {
        range.setStart(node, from);
        range.setEnd(node, from + 1);
        const { x, y, height } = range.getBoundingClientRect();
        return { x, y, height };
      };
      const first = glyph(0);
      const last = glyph(4);
      const caret = (at: number) => {
        range.setStart(node, at);
        range.collapse(true);
        const { x, y, width, height } = range.getBoundingClientRect();
        return { x: x + width / 2, y: y + height / 2 };
      };
      return { first, last, start: caret(0), end: caret(node.textContent?.length ?? 0) };
    });
    // Use native pointer selection. WebKit does not select a shadow tree range
    // from a call to the document-level Selection.addRange().
    const { start, end } = glyphs;
    const dx = (end.x - start.x) * 0.03;
    const dy = (end.y - start.y) * 0.03;
    await page.mouse.move(start.x + dx, start.y + dy);
    await page.mouse.down();
    await page.mouse.move(end.x - dx, end.y - dy, { steps: 10 });
    await page.mouse.up();
    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.toString()))
      .toBe("검토 완료");
    expect(glyphs.last.x).toBeGreaterThan(glyphs.first.x + 5);
    if (i === 0) {
      expect(glyphs.last.y).toBeLessThan(glyphs.first.y - 5);
      await captureSheet(page, info, 3401);
    } else {
      expect(glyphs.last.y).toBeCloseTo(glyphs.first.y, 0);
    }
  }
});
