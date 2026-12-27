import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import { colIndexToLetters, isTruthyXmlAttr, parseCellRef } from "./xlsx-cols.js";
import { parseSheetRels } from "./xlsx-links.js";
import { resolvePresetTableStyle } from "./xlsx-table-presets.js";
import {
  reconcileSharedEdge,
  resolveTableCellFormat,
  type TableCellFormat,
  type TableOptions,
  type TableRegion,
} from "./xlsx-table-styles.js";
import type { XlsxCell, XlsxSheet, XlsxTableStyle } from "./xlsx-types.js";

const FALLBACK_STYLE_NAME = "TableStyleMedium2";
/** Built-in styles start on their second row stripe; custom ones follow their definition. */
const PRESET_ROW_STRIPE_SHIFT = 1;

interface ActiveTableStyle {
  style: XlsxTableStyle;
  options: TableOptions;
}

function resolveTableStyle(
  tableBody: string,
  sheet: XlsxSheet,
  themeSlots: readonly string[],
): ActiveTableStyle | undefined {
  const header = matchTagBlocks(tableBody, "tableStyleInfo")[0]?.header ?? "";
  const rawName = getXmlAttr(header, "name");
  if (!rawName) return undefined;
  const catalog = sheet.tableStyles;
  const candidates = [decodeXmlEntities(rawName), catalog?.defaultName, FALLBACK_STYLE_NAME];
  for (const name of candidates) {
    if (!name) continue;
    const custom = catalog?.custom.get(name.toLowerCase());
    const style = custom ?? resolvePresetTableStyle(name, themeSlots);
    if (!style) continue;
    const flag = (attr: string) => isTruthyXmlAttr(getXmlAttr(header, attr));
    return {
      style,
      options: {
        rowStripes: flag("showRowStripes"),
        columnStripes: flag("showColumnStripes"),
        firstColumn: flag("showFirstColumn"),
        lastColumn: flag("showLastColumn"),
        rowStripeShift: custom ? 0 : PRESET_ROW_STRIPE_SHIFT,
      },
    };
  }
  return undefined;
}

function applyTableFormat(
  cell: XlsxCell,
  format: TableCellFormat,
  normalColor: string | undefined,
): void {
  if (format.fill && !cell.fill && !cell.gradientFill) cell.fill = format.fill;
  // Text left at the workbook default counts as unformatted, so the table colour shows through.
  if (format.color && (!cell.color || cell.color === normalColor)) cell.color = format.color;
  for (const key of ["bold", "italic", "strike"] as const) {
    if (format[key]) cell[key] ??= true;
  }
  if (format.underline) cell.underline ??= format.underline;
  for (const [name, edge] of Object.entries(format.edges)) {
    const key = name as keyof typeof format.edges;
    if (!cell.borders?.[key]) cell.borders = { ...cell.borders, [key]: edge.side };
  }
}

function isEmptyFormat(format: TableCellFormat): boolean {
  const { edges, ...rest } = format;
  return Object.keys(edges).length === 0 && Object.keys(rest).length === 0;
}

function applyTableStyle(sheet: XlsxSheet, region: TableRegion, active: ActiveTableStyle): void {
  const formats: TableCellFormat[][] = [];
  for (let r = region.r0; r <= region.r1; r++) {
    const row: TableCellFormat[] = [];
    const above = formats.at(-1);
    for (let c = region.c0; c <= region.c1; c++) {
      const format = resolveTableCellFormat(active.style, region, active.options, r, c);
      reconcileSharedEdge(row.at(-1), format, "right", "left");
      reconcileSharedEdge(above?.[row.length], format, "bottom", "top");
      row.push(format);
    }
    formats.push(row);
  }
  formats.forEach((row, i) => {
    row.forEach((format, j) => {
      if (isEmptyFormat(format)) return;
      const cell = ensureTableCell(sheet, region.r0 + i, region.c0 + j);
      applyTableFormat(cell, format, sheet.tableStyles?.normalColor);
    });
  });
}

function ensureTableCell(sheet: XlsxSheet, row: number, col: number): XlsxCell {
  const key = `${row}:${col}`;
  const existing = sheet.cells.get(key);
  if (existing) return existing;
  const ref = `${colIndexToLetters(col)}${row + 1}`;
  const cell: XlsxCell = { row, col, ref, value: "", rawType: "s" };
  sheet.cells.set(key, cell);
  return cell;
}

function applySingleTableXml(
  tableXml: string,
  sheet: XlsxSheet,
  themeSlots: readonly string[],
): void {
  const tableTag = matchTagBlocks(tableXml, "table")[0];
  if (!tableTag) return;
  const ref = getXmlAttr(tableTag.header, "ref");
  if (!ref?.includes(":")) return;
  const [startRef = "", endRef = ""] = ref.split(":");
  const start = parseCellRef(startRef);
  const end = parseCellRef(endRef);
  const r0 = Math.min(start.row, end.row);
  const r1 = Math.max(start.row, end.row);
  const c0 = Math.min(start.col, end.col);
  const c1 = Math.max(start.col, end.col);
  // Guard huge synthetic table ranges so we never exhaust memory.
  if ((r1 - r0 + 1) * (c1 - c0 + 1) > 50_000) return;

  const headerCount = Math.max(
    0,
    Number.parseInt(getXmlAttr(tableTag.header, "headerRowCount") ?? "1", 10) || 0,
  );
  const totalsCount = Math.max(
    0,
    Number.parseInt(getXmlAttr(tableTag.header, "totalsRowCount") ?? "0", 10) || 0,
  );
  const active = resolveTableStyle(tableTag.body, sheet, themeSlots);
  if (!active) return;
  const region = { r0, r1, c0, c1, dataStart: r0 + headerCount, dataEnd: r1 - totalsCount };
  applyTableStyle(sheet, region, active);
}

/** Loads worksheet `<tableParts>` XML and applies theme-aware table styles without overriding cell styles (#1694). */
export async function applyWorkbookSheetTables(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  sheetPath: string,
  sheetXml: string,
  sheet: XlsxSheet,
  themeSlots: readonly string[],
  budget: ZipReadBudget,
): Promise<void> {
  if (!sheetXml.includes("tablePart")) return;
  const slash = sheetPath.lastIndexOf("/");
  const dir = slash >= 0 ? sheetPath.slice(0, slash) : "xl/worksheets";
  const file = slash >= 0 ? sheetPath.slice(slash + 1) : sheetPath;
  const relsPath = `${dir}/_rels/${file}.rels`.toLowerCase();
  const relsEntry = entries.find((e) => e.name.toLowerCase() === relsPath);
  if (!relsEntry) return;
  const relsXml = await readZipEntryText(bytes, relsEntry, { budget });
  const rels = parseSheetRels(relsXml, dir);
  for (const part of matchTagBlocks(sheetXml, "tablePart")) {
    const rId = getXmlAttr(part.header, "r:id");
    const target = rId ? rels.get(rId)?.toLowerCase() : undefined;
    if (!target) continue;
    const tableEntry = entries.find((e) => e.name.toLowerCase() === target);
    if (!tableEntry) continue;
    const tableXml = await readZipEntryText(bytes, tableEntry, { budget });
    applySingleTableXml(tableXml, sheet, themeSlots);
  }
}
