import { expect, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

test("a rotated XLSX final glyph is natively clipped to the canvas cell #3757", async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    const lastRect = new WeakMap<CanvasRenderingContext2D, [number, number]>();
    const rect = CanvasRenderingContext2D.prototype.rect;
    CanvasRenderingContext2D.prototype.rect = function (x, y, w, h) {
      const m = this.getTransform();
      lastRect.set(this, [m.f + y * m.d, m.f + (y + h) * m.d]);
      rect.call(this, x, y, w, h);
    };
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, max) {
      if (text === "ABC") this.canvas.dataset.nativeClip = lastRect.get(this)?.join(",");
      if (max === undefined) fill.call(this, text, x, y);
      else fill.call(this, text, x, y, max);
    };
  });
  const styles =
    '<cellXfs><xf/><xf applyAlignment="1"><alignment horizontal="center" vertical="center" textRotation="45"/></xf></cellXfs>';
  await openStyledSheet(
    page,
    styles,
    '<sheetData><row r="1" ht="10.5" customHeight="1"><c r="A1" s="1" t="str"><v>ABC</v></c></row><row r="2"><c r="A2" t="str"><v>채우기 확인</v></c></row></sheetData>',
  );
  const span = page.locator(".text-layer span").filter({ hasText: /C$/ });
  await expect(span).toHaveCount(1);
  const selection = await span.evaluate((element) => {
    const node = [...element.childNodes].find((child) => child.nodeType === Node.TEXT_NODE);
    const canvas = element.closest(".page-slot")?.querySelector("canvas");
    if (!node?.textContent || !canvas?.dataset.nativeClip) throw new Error("Missing cell geometry");
    const offset = node.textContent.length - 1;
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    const glyph = range.getBoundingClientRect();
    const painted = canvas.getBoundingClientRect();
    const [low, high] = canvas.dataset.nativeClip
      .split(",")
      .map((v) => painted.top + (Number(v) * painted.height) / canvas.height);
    return {
      outside: Math.max(low - glyph.top, glyph.bottom - high),
      width: glyph.width,
      clip: getComputedStyle(element).clipPath,
    };
  });
  expect(selection.width).toBeGreaterThan(1);
  expect(selection.outside).toBeGreaterThan(1);
  expect(selection.clip).toMatch(/^polygon\(/);
  await captureSheet(page, info, 3757);
});
