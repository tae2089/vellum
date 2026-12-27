import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { normalizeArgb } from "./xlsx-colors.js";
import { parseCellRef } from "./xlsx-cols.js";
import type { XlsxSheet, XlsxSparkline } from "./xlsx-types.js";

function firstTagOf(xml: string, a: string, b: string) {
  return matchTagBlocks(xml, a)[0] ?? matchTagBlocks(xml, b)[0];
}

function stripSheetPrefix(ref: string): string {
  const bang = ref.lastIndexOf("!");
  return (bang >= 0 ? ref.slice(bang + 1) : ref).replace(/\$/g, "").trim();
}

function readRangeNumbers(rangeRef: string, sheet: XlsxSheet): number[] {
  const clean = stripSheetPrefix(rangeRef);
  if (!clean) return [];
  const [a = "", b = a] = clean.split(":");
  const s = parseCellRef(a);
  const e = parseCellRef(b);
  const r0 = Math.min(s.row, e.row);
  const r1 = Math.max(s.row, e.row);
  const c0 = Math.min(s.col, e.col);
  const c1 = Math.max(s.col, e.col);
  if ((r1 - r0 + 1) * (c1 - c0 + 1) > 1000) return [];
  const out: number[] = [];
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const cell = sheet.cells.get(`${r}:${c}`);
      const num =
        cell?.rawNumericValue !== undefined
          ? cell.rawNumericValue
          : cell?.value
            ? Number(cell.value.replace(/,/g, ""))
            : Number.NaN;
      if (Number.isFinite(num)) out.push(num);
    }
  }
  return out;
}

function parseSingleSparklineGroup(
  grp: { header: string; body: string },
  sheet: XlsxSheet,
): XlsxSparkline[] {
  const rawType = (getXmlAttr(grp.header, "type") ?? "line").toLowerCase();
  const type: XlsxSparkline["type"] =
    rawType === "column" || rawType === "stacked" ? rawType : "line";
  const seriesTag = firstTagOf(grp.body, "x14:colorSeries", "colorSeries");
  const negTag = firstTagOf(grp.body, "x14:colorNegative", "colorNegative");
  const color =
    (seriesTag ? normalizeArgb(getXmlAttr(seriesTag.header, "rgb")) : undefined) ?? "#2563eb";
  const negativeColor = negTag ? normalizeArgb(getXmlAttr(negTag.header, "rgb")) : "#dc2626";
  const items = matchTagBlocks(grp.body, "sparkline");
  const out: XlsxSparkline[] = [];
  for (const sp of items) {
    const f = firstTagOf(sp.body, "xm:f", "f")?.body.trim();
    const sqref = firstTagOf(sp.body, "xm:sqref", "sqref")?.body.trim();
    if (!f || !sqref) continue;
    const target = parseCellRef(stripSheetPrefix(sqref));
    out.push({
      row: target.row,
      col: target.col,
      type,
      values: readRangeNumbers(f, sheet),
      color,
      ...(negativeColor ? { negativeColor } : {}),
    });
    sheet.rows = Math.max(sheet.rows, target.row + 1);
    sheet.cols = Math.max(sheet.cols, target.col + 1);
  }
  return out;
}

/** Parses OOXML `<x14:sparklineGroups>` (line, column, stacked win/loss) into `sheet.sparklines` (#1696). */
export function parseXlsxSparklines(sheetXml: string, sheet: XlsxSheet): void {
  if (!sheetXml.includes("sparkline")) return;
  const groups = matchTagBlocks(sheetXml, "sparklineGroup");
  const out = groups.flatMap((grp) => parseSingleSparklineGroup(grp, sheet));
  if (out.length > 0) sheet.sparklines = out;
}
