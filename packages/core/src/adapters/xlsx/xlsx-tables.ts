import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import { blendHexColors, DEFAULT_THEME_SLOTS } from "./xlsx-colors.js";
import { colIndexToLetters, isTruthyXmlAttr, parseCellRef } from "./xlsx-cols.js";
import { parseSheetRels } from "./xlsx-links.js";
import type { XlsxCell, XlsxSheet } from "./xlsx-types.js";

interface TablePalette {
  headerFill: string;
  headerColor: string;
  headerBold: boolean;
  stripeFill: string;
  borderColor: string;
}

function resolveTableAccent(styleName: string, themeSlots: readonly string[]): string {
  const numMatch = /(\d+)$/.exec(styleName);
  const idx = numMatch?.[1] ? Number.parseInt(numMatch[1], 10) : 2;
  // Excel TableStyle{Light,Medium,Dark}{N}: 1=dk1, 2=accent1, 3=accent2, ..., 7=accent6
  const slotMap = [1, 1, 4, 5, 6, 7, 8, 9];
  const slotIdx = slotMap[((idx - 1) % 7) + 1] ?? 4;
  return themeSlots[slotIdx] ?? DEFAULT_THEME_SLOTS[slotIdx] ?? "#4472c4";
}

function buildTablePalette(styleName: string, themeSlots: readonly string[]): TablePalette {
  const accent = resolveTableAccent(styleName, themeSlots);
  const lower = styleName.toLowerCase();
  if (lower.startsWith("tablestylelight")) {
    return {
      headerFill: "#f8fafc",
      headerColor: "#0f172a",
      headerBold: true,
      stripeFill: blendHexColors(accent, "#ffffff", 0.14),
      borderColor: blendHexColors(accent, "#cbd5e1", 0.55),
    };
  }
  if (lower.startsWith("tablestyledark")) {
    return {
      headerFill: "#1e293b",
      headerColor: "#ffffff",
      headerBold: true,
      stripeFill: blendHexColors(accent, "#e2e8f0", 0.25),
      borderColor: "#334155",
    };
  }
  // Medium (default)
  return {
    headerFill: accent,
    headerColor: "#ffffff",
    headerBold: true,
    stripeFill: blendHexColors(accent, "#ffffff", 0.18),
    borderColor: blendHexColors(accent, "#ffffff", 0.55),
  };
}

function applyTotalRowStyle(cell: XlsxCell, borderColor: string): void {
  if (cell.bold === undefined) cell.bold = true;
  if (!cell.borders?.top) {
    cell.borders = { ...cell.borders, top: { style: "thin", color: borderColor } };
  }
  if (!cell.borders?.bottom) {
    cell.borders = { ...cell.borders, bottom: { style: "double", color: borderColor } };
  }
}

function applyStyleToTableCell(
  cells: Map<string, XlsxCell>,
  r: number,
  c: number,
  isHeader: boolean,
  isTotal: boolean,
  isStripe: boolean,
  emphasize: boolean,
  palette: TablePalette,
): void {
  const key = `${r}:${c}`;
  const cell: XlsxCell = cells.get(key) ?? {
    row: r,
    col: c,
    ref: `${colIndexToLetters(c)}${r + 1}`,
    value: "",
    rawType: "s",
  };
  if (isHeader) {
    if (!cell.fill) cell.fill = palette.headerFill;
    if (!cell.color) cell.color = palette.headerColor;
    if (cell.bold === undefined && palette.headerBold) cell.bold = true;
  } else if (isTotal) {
    applyTotalRowStyle(cell, palette.borderColor);
  } else {
    if (emphasize) cell.bold ??= true;
    if (isStripe && !cell.fill) cell.fill = palette.stripeFill;
    if (!cell.borders?.bottom) {
      cell.borders = { ...cell.borders, bottom: { style: "thin", color: palette.borderColor } };
    }
  }
  cells.set(key, cell);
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
  const styleInfo = matchTagBlocks(tableTag.body, "tableStyleInfo")[0];
  const styleName =
    (styleInfo ? getXmlAttr(styleInfo.header, "name") : null) ?? "TableStyleMedium2";
  const header = styleInfo?.header ?? "";
  const showRowStripes = isTruthyXmlAttr(getXmlAttr(header, "showRowStripes"));
  const showFirstColumn = isTruthyXmlAttr(getXmlAttr(header, "showFirstColumn"));
  const palette = buildTablePalette(styleName, themeSlots);

  const dataStart = r0 + headerCount;
  const dataEnd = r1 - totalsCount;
  for (let r = r0; r <= r1; r++) {
    const isHeader = r < dataStart;
    const isTotal = totalsCount > 0 && r > dataEnd;
    const isStripe = showRowStripes && !isHeader && !isTotal && (r - dataStart) % 2 === 1;
    for (let c = c0; c <= c1; c++) {
      applyStyleToTableCell(
        sheet.cells,
        r,
        c,
        isHeader,
        isTotal,
        isStripe,
        showFirstColumn && c === c0,
        palette,
      );
    }
  }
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
