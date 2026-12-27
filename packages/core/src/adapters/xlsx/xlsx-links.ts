import { isSafeExternalUrl } from "../../url-policy.js";
import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import { normalizeZipPath, parseCellRef } from "./xlsx-cols.js";
import type { XlsxCell, XlsxSheet } from "./xlsx-types.js";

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

/** Resolve only visible sheets and direct A1 ranges, never evaluate workbook formulas. */
export function resolveWorkbookHyperlinkTargets(sheets: readonly XlsxSheet[], xml = ""): void {
  const names = definedTargets(xml);
  const index = new Map(sheets.map((sheet, i) => [sheet.name.toLowerCase(), i]));
  for (const sheet of sheets) {
    const source = sheet.name.toLowerCase();
    for (const cell of sheet.cells.values()) {
      if (!cell.hyperlinkLocation) continue;
      const raw = cell.hyperlinkLocation.trim().replace(/^#/, "").toLowerCase();
      const target = (names.get(`${source}!${raw}`) ?? names.get(`!${raw}`) ?? raw).toLowerCase();
      assignDestination(cell, source, target, index);
    }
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
    cell.hyperlinkSheetIndex = idx;
    cell.hyperlinkCell = parseCellRef(address.split(":")[0] ?? address);
  } else if (bang < 0 && index.has(target)) cell.hyperlinkSheetIndex = index.get(target);
}
