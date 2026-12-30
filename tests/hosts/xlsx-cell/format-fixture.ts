import type { Page } from "@playwright/test";
import { openStyledSheet } from "../xlsx-style-fixture";

const escapeXml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

/** One number per row in column A, each with its own format code; returns the sheet's pixels. */
export async function drawNumbers(
  p: Page,
  cells: readonly { value: number; format: string }[],
  width = 16,
  date1904 = false,
) {
  const numFmts = cells
    .map((c, i) => `<numFmt numFmtId="${164 + i}" formatCode="${escapeXml(c.format)}"/>`)
    .join("");
  const xfs = cells.map((_, i) => `<xf numFmtId="${164 + i}"/>`).join("");
  const rows = cells
    .map((c, i) => `<row r="${i + 1}"><c r="A${i + 1}" s="${i + 1}"><v>${c.value}</v></c></row>`)
    .join("");
  const canvas = await openStyledSheet(
    p,
    `<numFmts>${numFmts}</numFmts><cellXfs><xf/>${xfs}</cellXfs>`,
    `<cols><col min="1" max="1" width="${width}" customWidth="1"/></cols><sheetData>${rows}</sheetData>`,
    date1904,
  );
  return canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
}
