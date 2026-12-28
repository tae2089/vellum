import { expect, type Page, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

async function draw(p: Page, name: string) {
  const canvas = await openStyledSheet(
    p,
    `<fonts><font/><font><sz val="16"/><name val="${name}"/></font></fonts><cellXfs><xf/><xf fontId="1"/></cellXfs>`,
    '<cols><col min="1" max="1" width="30" customWidth="1"/></cols><sheetData><row r="1"><c r="A1" s="1" t="inlineStr"><is><t>illicit WWW filial 123</t></is></c></row></sheetData>',
  );
  return canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
}

test("#2755 cells are drawn in the fonts they name", async ({ page: p }, info) => {
  // Only the fallback kind is certain on every machine, so compare the three kinds.
  const mono = await draw(p, "Courier New");
  const serif = await draw(p, "Times New Roman");
  const sans = await draw(p, "Arial");
  expect(new Set([mono, serif, sans]).size).toBe(3);
  await openStyledSheet(
    p,
    '<fonts><font/><font><name val="Courier New"/></font><font><name val="Times New Roman"/></font><font><name val="Arial"/></font><font><name val="Georgia"/></font></fonts><cellXfs><xf/><xf fontId="1"/><xf fontId="2"/><xf fontId="3"/><xf fontId="4"/></cellXfs>',
    `<cols><col min="1" max="1" width="30" customWidth="1"/></cols><sheetData>${["Courier New", "Times New Roman", "Arial", "Georgia"].map((name, i) => `<row r="${i + 1}"><c r="A${i + 1}" s="${i + 1}" t="inlineStr"><is><t>${name}</t></is></c></row>`).join("")}<row r="5"><c r="A5" t="inlineStr"><is><r><rPr><rFont val="Courier New"/></rPr><t>Courier and </t></r><r><rPr><rFont val="Times New Roman"/></rPr><t>Times</t></r></is></c></row></sheetData>`,
  );
  await captureSheet(p, info, 2755);
});
