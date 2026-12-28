import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../../office-zip.js";
import { createUnstoredCell } from "../xlsx-cols.js";
import { parseSheetRels } from "../xlsx-links.js";
import { parseXlsxRangeRef, type XlsxRangeRef } from "../xlsx-range-ref.js";
import type { XlsxCell, XlsxSheet, XlsxTableElementFormat, XlsxTableStyle } from "../xlsx-types.js";
import { resolvePivotBands } from "./pivot-bands.js";
import { pivotCellFormat, pivotFlag, pivotOffset, readPivotAxes } from "./pivot-grid.js";

const MAX_STYLED_PIVOT_CELLS = 50_000;

function applyBandCell(cell: XlsxCell, style: XlsxTableElementFormat, normalColor?: string): void {
  if (style.fill && !cell.fill && !cell.gradientFill && !cell.patternFill) cell.fill = style.fill;
  if (style.color && (!cell.color || cell.color === normalColor)) cell.color = style.color;
  cell.bold ??= style.bold;
  cell.italic ??= style.italic;
  cell.strike ??= style.strike;
  cell.underline ??= style.underline;
  for (const side of ["left", "right", "top", "bottom"] as const) {
    const border = style.borders?.[side];
    if (border && !cell.borders?.[side]) cell.borders = { ...cell.borders, [side]: border };
  }
}

interface RowBand {
  first: number;
  last: number;
  style: XlsxTableElementFormat;
}

function rowBands(
  pivot: { header: string; body: string },
  info: string,
  location: string,
  range: { startRow: number; endRow: number },
  styles: ReturnType<typeof resolvePivotBands>,
): RowBand[] {
  if (!styles) return [];
  const { startRow, endRow } = range;
  const bands: RowBand[] = [];
  const firstHeader = startRow + pivotOffset(location, "firstHeaderRow", 0);
  const firstData = startRow + pivotOffset(location, "firstDataRow", 1);
  const rowItems = matchTagBlocks(pivot.body, "rowItems")[0];
  const lastItem = rowItems && matchTagBlocks(rowItems.body, "i").at(-1);
  const grand = !rowItems || (lastItem && getXmlAttr(lastItem.header, "t") === "grand");
  if (styles.headerRow && pivotFlag(info, "showColHeaders")) {
    bands.push({
      first: firstHeader,
      last: Math.min(endRow, firstData - 1),
      style: styles.headerRow,
    });
  }
  if (
    styles.totalRow &&
    endRow >= firstData &&
    grand &&
    pivotFlag(pivot.header, "colGrandTotals")
  ) {
    bands.push({ first: endRow, last: endRow, style: styles.totalRow });
  }
  return bands;
}

function applyPivotCell(
  sheet: XlsxSheet,
  row: number,
  col: number,
  format: XlsxTableElementFormat,
): void {
  const key = `${row}:${col}`;
  const cell = sheet.cells.get(key) ?? createUnstoredCell(sheet, row, col);
  applyBandCell(cell, format, sheet.tableStyles?.normalColor);
  sheet.cells.set(key, cell);
}

function styleCachedGrid(
  sheet: XlsxSheet,
  range: XlsxRangeRef,
  styles: XlsxTableStyle,
  axes: ReturnType<typeof readPivotAxes>,
): void {
  for (let row = range.startRow; row <= range.endRow; row++) {
    for (let col = range.startCol; col <= range.endCol; col++) {
      const format = pivotCellFormat(styles, axes, row, col);
      if (format) applyPivotCell(sheet, row, col, format);
    }
  }
}

function stylePivot(
  xml: string,
  sheet: XlsxSheet,
  theme: readonly string[],
  remaining: number,
): number {
  const pivot = matchTagBlocks(xml, "pivotTableDefinition")[0];
  if (!pivot) return 0;
  const location = matchTagBlocks(pivot.body, "location")[0]?.header ?? "";
  const ref = parseXlsxRangeRef(getXmlAttr(location, "ref") ?? "");
  if (!ref || ref.sheet || ref.endRow >= sheet.rows || ref.endCol >= sheet.cols) return 0;
  const info = matchTagBlocks(pivot.body, "pivotTableStyleInfo")[0];
  if (!info) return 0;
  const name =
    getXmlAttr(info.header, "name") ?? sheet.tableStyles?.defaultPivotName ?? "PivotStyleLight16";
  const custom = sheet.tableStyles?.custom.get(name.toLowerCase());
  const elements = custom?.elements ?? resolvePivotBands(name, theme);
  if (!elements) return 0;
  const width = ref.endCol - ref.startCol + 1;
  const area = (ref.endRow - ref.startRow + 1) * width;
  if (area <= remaining) {
    const axes = readPivotAxes(pivot, info.header, location, ref);
    styleCachedGrid(sheet, ref, custom ?? { elements }, axes);
    return area;
  }
  // Retain the earlier header/total-row fallback when styling the entire table would exceed the cap.
  const bands = rowBands(pivot, info.header, location, ref, elements);
  const count = bands.reduce((n, band) => n + Math.max(0, band.last - band.first + 1) * width, 0);
  if (count > remaining) return 0;
  for (const band of bands) {
    for (let row = band.first; row <= band.last; row++) {
      for (let col = ref.startCol; col <= ref.endCol; col++) {
        applyPivotCell(sheet, row, col, band.style);
      }
    }
  }
  return count;
}

function pivotPartIds(sheetXml: string, relationships: string): Set<string> {
  const ids = new Set<string>();
  for (const part of matchTagBlocks(sheetXml, "pivotTablePart")) {
    const id = getXmlAttr(part.header, "r:id");
    if (id) ids.add(id);
  }
  for (const rel of matchTagBlocks(relationships, "Relationship")) {
    if (!getXmlAttr(rel.header, "Type")?.endsWith("/pivotTable")) continue;
    const id = getXmlAttr(rel.header, "Id");
    if (id) ids.add(id);
  }
  return ids;
}

/** Paints stored pivot results; it never opens a pivot cache or recalculates a result. */
export async function applyPivotStyles(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  sheetPath: string,
  sheetXml: string,
  sheet: XlsxSheet,
  theme: readonly string[],
  budget: ZipReadBudget,
): Promise<void> {
  if (
    !sheetXml.includes("pivotTable") &&
    !entries.some((e) => e.name.toLowerCase().startsWith("xl/pivottables/"))
  )
    return;
  const slash = sheetPath.lastIndexOf("/");
  const dir = sheetPath.slice(0, slash);
  const relsPath = `${dir}/_rels/${sheetPath.slice(slash + 1)}.rels`.toLowerCase();
  const relsEntry = entries.find((entry) => entry.name.toLowerCase() === relsPath);
  if (!relsEntry) return;
  const relsXml = await readZipEntryText(bytes, relsEntry, { budget });
  const rels = parseSheetRels(relsXml, dir);
  let remaining = MAX_STYLED_PIVOT_CELLS;
  for (const id of pivotPartIds(sheetXml, relsXml)) {
    const path = rels.get(id)?.toLowerCase();
    const entry = path && entries.find((file) => file.name.toLowerCase() === path);
    if (!entry) continue;
    remaining -= stylePivot(
      await readZipEntryText(bytes, entry, { budget }),
      sheet,
      theme,
      remaining,
    );
    if (remaining <= 0) return;
  }
}
