import type { PageLink } from "../../types.js";
import { isSafeExternalUrl } from "../../url-policy.js";
import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import { normalizeZipPath, parseCellRef } from "./xlsx-cols.js";
import type { XlsxCell, XlsxMergeRange, XlsxSheet } from "./xlsx-types.js";

/** Loads worksheet `.rels` and applies `<hyperlinks>` to parsed cells (#1597). */
export async function applyWorkbookSheetHyperlinks(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  sheetPath: string,
  sheetXml: string,
  cells: Map<string, XlsxCell>,
  budget: ZipReadBudget,
): Promise<void> {
  if (sheetXml.includes("<hyperlink")) {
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
  applySheetHyperlinks(sheetXml, rels, cells);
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

function expandHyperlinkCells(ref: string): Array<{ row: number; col: number }> {
  const [startRef, endRef] = ref.split(":");
  if (!startRef) return [];
  const s = parseCellRef(startRef);
  if (!endRef) return [s];
  const e = parseCellRef(endRef);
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
): void {
  if (extUri && isSafeExternalUrl(extUri)) {
    cell.hyperlink = extUri;
  } else if (location) {
    cell.hyperlinkLocation = location;
  } else {
    return;
  }
  if (!cell.color) cell.color = "#2563eb";
  cell.underline = true;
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

/** Applies `<hyperlinks>` definitions from worksheet XML onto parsed cells (#1597). */
export function applySheetHyperlinks(
  sheetXml: string,
  sheetRels: ReadonlyMap<string, string>,
  cells: Map<string, XlsxCell>,
): void {
  for (const hl of matchTagBlocks(sheetXml, "hyperlink")) {
    const ref = getXmlAttr(hl.header, "ref");
    if (!ref) continue;
    const rId = getXmlAttr(hl.header, "r:id");
    const location = getXmlAttr(hl.header, "location");
    const extUri = rId ? sheetRels.get(rId) : undefined;
    for (const pos of expandHyperlinkCells(ref)) {
      const cell = cells.get(`${pos.row}:${pos.col}`);
      if (cell) applyLinkToCell(cell, extUri, location);
    }
  }
}

function extractSheetNameFromLocation(location: string): string {
  const trimmed = location.trim();
  const bang = trimmed.lastIndexOf("!");
  const raw = bang >= 0 ? trimmed.slice(0, bang) : trimmed;
  return raw.replace(/^'(.*)'$/, "$1").replace(/''/g, "'");
}

/** Resolves internal `hyperlinkLocation` sheet names to visible 0-based sheet indices (#1597). */
export function resolveWorkbookHyperlinkTargets(sheets: readonly XlsxSheet[]): void {
  const indexByName = new Map<string, number>();
  for (let i = 0; i < sheets.length; i++) {
    const name = sheets[i]?.name;
    if (name) indexByName.set(name.toLowerCase(), i);
  }
  for (const sheet of sheets) {
    for (const cell of sheet.cells.values()) {
      if (!cell.hyperlinkLocation) continue;
      const targetName = extractSheetNameFromLocation(cell.hyperlinkLocation).toLowerCase();
      const idx = indexByName.get(targetName);
      if (idx !== undefined) cell.hyperlinkSheetIndex = idx;
    }
  }
}

export interface XlsxLinkLayout {
  width: number;
  height: number;
  colWidths: number[];
  hiddenCells: Set<string>;
  mergeByOrigin: Map<string, XlsxMergeRange>;
}

function cellToPageLink(
  cell: XlsxCell,
  layout: XlsxLinkLayout,
  pageIndex: number,
  linkIdx: number,
  sheetStartPages: ReadonlyMap<number, number>,
  getRect: (
    r: number,
    c: number,
    merge?: XlsxMergeRange,
  ) => { x: number; y: number; w: number; h: number },
): PageLink | null {
  if (!cell.hyperlink && cell.hyperlinkSheetIndex === undefined) return null;
  if (cell.col >= layout.colWidths.length || layout.hiddenCells.has(`${cell.row}:${cell.col}`)) {
    return null;
  }
  const destPageIndex =
    cell.hyperlinkSheetIndex !== undefined
      ? (sheetStartPages.get(cell.hyperlinkSheetIndex) ?? null)
      : null;
  const uri = destPageIndex !== null ? null : (cell.hyperlink ?? null);
  if (destPageIndex === null && (!uri || !isSafeExternalUrl(uri))) return null;
  const rect = getRect(cell.row, cell.col, layout.mergeByOrigin.get(`${cell.row}:${cell.col}`));
  if (rect.w <= 0 || rect.h <= 0) return null;
  return {
    id: `xlsx-link-${pageIndex}-${linkIdx}`,
    pageIndex,
    rect: {
      left: rect.x / layout.width,
      top: rect.y / layout.height,
      width: rect.w / layout.width,
      height: rect.h / layout.height,
    },
    uri,
    destPageIndex,
  };
}

/** Builds normalized `PageLink` hit regions for a rendered XLSX sheet page (#1597). */
export function buildXlsxPageLinks(
  layout: XlsxLinkLayout,
  pageCells: readonly XlsxCell[],
  pageIndex: number,
  sheetStartPages: ReadonlyMap<number, number>,
  getRect: (
    r: number,
    c: number,
    merge?: XlsxMergeRange,
  ) => { x: number; y: number; w: number; h: number },
): PageLink[] {
  const links: PageLink[] = [];
  for (const cell of pageCells) {
    const link = cellToPageLink(cell, layout, pageIndex, links.length, sheetStartPages, getRect);
    if (link) links.push(link);
  }
  return links;
}
