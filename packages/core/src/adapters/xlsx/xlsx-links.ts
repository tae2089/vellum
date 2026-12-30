import { isSafeExternalUrl } from "../../url-policy.js";
import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { XLSX_MAX_COLS, XLSX_MAX_ROWS } from "../office-limits.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import { colIndexToLetters, isColHidden, normalizeZipPath, parseCellRef } from "./xlsx-cols.js";
import type { XlsxCell, XlsxSheet } from "./xlsx-types.js";

const MAX_BLANK_LINKS_PER_SHEET = 4096;
const MAX_BLANK_LINKS_PER_BOOK = 20_000;
const noHiddenCols = new Set<number>();
const blankLinksPerBook = new WeakMap<ZipReadBudget, number>();
// Worksheet relationship resolution precedes workbook target resolution. Hold link-only cells
// until their final sheet and visibility are known, without changing the parsed data-cell map.
const pendingBlankLinks = new WeakMap<ReadonlyMap<string, XlsxCell>, Map<string, XlsxCell>>();

/** Loads worksheet `.rels` and applies `<hyperlinks>` to parsed cells (#1597). */
export async function applyWorkbookSheetHyperlinks(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  sheetPath: string,
  sheetXml: string,
  cells: Map<string, XlsxCell>,
  budget: ZipReadBudget,
): Promise<void> {
  if (/<(?:[\w.-]+:)?hyperlink\b/.test(sheetXml)) {
    await applyExplicitLinks(bytes, entries, sheetPath, sheetXml, cells, budget);
  }
  applyFormulaHyperlinks(cells);
}

async function applyExplicitLinks(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  sheetPath: string,
  sheetXml: string,
  cells: Map<string, XlsxCell>,
  budget: ZipReadBudget,
): Promise<void> {
  const slash = sheetPath.lastIndexOf("/");
  const dir = slash >= 0 ? sheetPath.slice(0, slash) : "xl/worksheets";
  const file = slash >= 0 ? sheetPath.slice(slash + 1) : sheetPath;
  const relsPath = `${dir}/_rels/${file}.rels`.toLowerCase();
  const relsEntry = entries.find((e) => e.name.toLowerCase() === relsPath);
  const relsXml = relsEntry ? await readZipEntryText(bytes, relsEntry, { budget }) : "";
  const rels = relsXml ? parseSheetRels(relsXml, dir) : new Map<string, string>();
  const used = blankLinksPerBook.get(budget) ?? 0;
  const limit = Math.min(MAX_BLANK_LINKS_PER_SHEET, MAX_BLANK_LINKS_PER_BOOK - used);
  applySheetHyperlinks(sheetXml, rels, cells, limit);
  blankLinksPerBook.set(budget, used + (pendingBlankLinks.get(cells)?.size ?? 0));
}

/** Parses worksheet `.rels` preserving full external URLs (http/https/mailto/tel) (#1597). */
export function parseSheetRels(xml: string, baseDir = "xl/worksheets"): Map<string, string> {
  const rels = new Map<string, string>();
  for (const rel of matchTagBlocks(xml, "Relationship")) {
    const id = getXmlAttr(rel.header, "Id");
    const target = getXmlAttr(rel.header, "Target");
    if (!id || !target) continue;
    const mode = getXmlAttr(rel.header, "TargetMode")?.toLowerCase();
    if (mode === "external" || /^[a-z][a-z0-9+.-]*:/i.test(target)) {
      rels.set(id, target);
    } else {
      rels.set(id, normalizeZipPath(baseDir, target));
    }
  }
  return rels;
}

function validLinkCell(ref: string) {
  if (!/^\$?[a-z]{1,3}\$?[1-9]\d{0,6}$/i.test(ref.trim())) return null;
  const cell = parseCellRef(ref.replaceAll("$", ""));
  return cell.row < XLSX_MAX_ROWS && cell.col < XLSX_MAX_COLS ? cell : null;
}

function expandHyperlinkCells(ref: string): Array<{ row: number; col: number }> {
  const [startRef = "", endRef, extra] = ref.split(":");
  if (extra !== undefined) return [];
  const s = validLinkCell(startRef);
  if (!s) return [];
  if (!endRef) return [s];
  const e = validLinkCell(endRef);
  if (!e) return [];
  const r0 = Math.min(s.row, e.row);
  const r1 = Math.max(s.row, e.row);
  const c0 = Math.min(s.col, e.col);
  const c1 = Math.max(s.col, e.col);
  if ((r1 - r0 + 1) * (c1 - c0 + 1) > 1000) return [s];
  const out: Array<{ row: number; col: number }> = [];
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) out.push({ row: r, col: c });
  }
  return out;
}

function applyLinkToCell(
  cell: XlsxCell,
  extUri: string | undefined,
  location: string | null,
  tooltip?: string,
): boolean {
  if (extUri && isSafeExternalUrl(extUri)) {
    const fragment = location?.trim().replace(/^#/, "");
    cell.hyperlink = fragment ? `${extUri.split("#", 1)[0]}#${fragment}` : extUri;
  } else if (location) {
    cell.hyperlinkLocation = location;
  } else {
    return false;
  }
  if (!cell.color) cell.color = "#2563eb";
  cell.underline = true;
  cell.hyperlinkTooltip = tooltip;
  return true;
}

// Read literal strings only. Never evaluate expressions, cell references or nested formulas.
const literalLink =
  /^=?\s*(?:_xlfn\.)?HYPERLINK\s*\(\s*"((?:[^"]|"")*)"\s*(?:[,;]\s*"((?:[^"]|"")*)"\s*)?\)$/i;

export function applyFormulaHyperlinks(cells: ReadonlyMap<string, XlsxCell>): void {
  for (const cell of cells.values()) {
    if (!cell.formula || cell.hyperlink || cell.hyperlinkLocation) continue;
    const match = literalLink.exec(cell.formula.trim());
    if (!match?.[1]) continue;
    const target = match[1].replaceAll('""', '"').trim();
    if (target.startsWith("#")) applyLinkToCell(cell, undefined, target.slice(1));
    else applyLinkToCell(cell, target, null);
    if (!cell.hasCachedValue && !cell.value) cell.value = match[2]?.replaceAll('""', '"') ?? target;
  }
}

function addBlankLink(
  blank: Map<string, XlsxCell>,
  key: string,
  pos: { row: number; col: number },
  uri: string | undefined,
  location: string | null,
  tooltip?: string,
) {
  const ref = `${colIndexToLetters(pos.col)}${pos.row + 1}`;
  const cell: XlsxCell = { ...pos, ref, value: "", rawType: "str" };
  if (applyLinkToCell(cell, uri, location, tooltip)) blank.set(key, cell);
}

/** Applies `<hyperlinks>` definitions from worksheet XML onto parsed cells (#1597). */
export function applySheetHyperlinks(
  sheetXml: string,
  sheetRels: ReadonlyMap<string, string>,
  cells: Map<string, XlsxCell>,
  blankLimit = MAX_BLANK_LINKS_PER_SHEET,
): void {
  const blank = pendingBlankLinks.get(cells) ?? new Map<string, XlsxCell>();
  for (const hl of matchTagBlocks(sheetXml, "hyperlink")) {
    const ref = getXmlAttr(hl.header, "ref");
    if (!ref) continue;
    const rId = getXmlAttr(hl.header, "r:id");
    const location = getXmlAttr(hl.header, "location");
    const tooltip = getXmlAttr(hl.header, "tooltip")?.trim().slice(0, 1024) || undefined;
    const extUri = rId ? sheetRels.get(rId) : undefined;
    for (const pos of expandHyperlinkCells(ref)) {
      const key = `${pos.row}:${pos.col}`;
      const cell = cells.get(key) ?? blank.get(key);
      if (cell) applyLinkToCell(cell, extUri, location, tooltip);
      else if (blank.size < blankLimit) addBlankLink(blank, key, pos, extUri, location, tooltip);
    }
  }
  if (blank.size > 0) pendingBlankLinks.set(cells, blank);
}

function definedTargets(xml: string) {
  const names = new Map<string, string>();
  const sheets = matchTagBlocks(xml, "sheet");
  for (const tag of matchTagBlocks(xml, "definedName")) {
    const name = getXmlAttr(tag.header, "name")?.toLowerCase();
    if (!name) continue;
    const scope = getXmlAttr(tag.header, "localSheetId");
    const sheet =
      scope === null ? "" : getXmlAttr(sheets[Number(scope)]?.header ?? "", "name")?.toLowerCase();
    if (sheet !== undefined) names.set(`${sheet}!${name}`, decodeXmlEntities(tag.body).trim());
  }
  return names;
}

function attachBlankLinks(sheet: XlsxSheet, resolve: (cell: XlsxCell) => void) {
  const blank = pendingBlankLinks.get(sheet.cells);
  if (!blank) return;
  pendingBlankLinks.delete(sheet.cells);
  for (const cell of blank.values()) {
    if (
      sheet.hiddenRows?.has(cell.row) ||
      isColHidden(sheet.hiddenCols ?? noHiddenCols, sheet.hiddenColRanges ?? [], cell.col)
    )
      continue;
    resolve(cell);
    if (!cell.hyperlink && cell.hyperlinkSheetIndex === undefined) continue;
    sheet.linkOnlyCells ??= [];
    sheet.linkOnlyCells.push(cell);
    sheet.rows = Math.max(sheet.rows, cell.row + 1);
    sheet.cols = Math.max(sheet.cols, cell.col + 1);
  }
}

/** Resolve only visible sheets and direct A1 ranges, never evaluate workbook formulas. */
export function resolveWorkbookHyperlinkTargets(sheets: readonly XlsxSheet[], xml = ""): void {
  const names = definedTargets(xml);
  const index = new Map(sheets.map((sheet, i) => [sheet.name.toLowerCase(), i]));
  for (const sheet of sheets) {
    const source = sheet.name.toLowerCase();
    const resolve = (cell: XlsxCell) => {
      if (!cell.hyperlinkLocation) return;
      const raw = cell.hyperlinkLocation.trim().replace(/^#/, "").toLowerCase();
      const target = (names.get(`${source}!${raw}`) ?? names.get(`!${raw}`) ?? raw).toLowerCase();
      assignDestination(cell, source, target, index);
    };
    for (const cell of sheet.cells.values()) resolve(cell);
    attachBlankLinks(sheet, resolve);
  }
}

function assignDestination(
  cell: XlsxCell,
  source: string,
  target: string,
  index: ReadonlyMap<string, number>,
): void {
  const bang = target.lastIndexOf("!");
  const name =
    bang < 0
      ? source
      : target
          .slice(0, bang)
          .replace(/^'(.*)'$/, "$1")
          .replace(/''/g, "'");
  const address = target.slice(bang + 1).replaceAll("$", "");
  const idx = index.get(name);
  if (idx === undefined) return;
  if (/^[a-z]{1,3}[1-9]\d{0,6}(:[a-z]{1,3}[1-9]\d{0,6})?$/.test(address)) {
    const [startRef = "", endRef] = address.split(":");
    const start = validLinkCell(startRef);
    if (!start || (endRef !== undefined && !validLinkCell(endRef))) return;
    cell.hyperlinkSheetIndex = idx;
    cell.hyperlinkCell = start;
  } else if (bang < 0 && index.has(target)) cell.hyperlinkSheetIndex = index.get(target);
}
