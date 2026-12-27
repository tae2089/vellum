import { VellumError } from "../../errors.js";
import { DOCX_MAX_TABLE_COLS, DOCX_MAX_TABLE_ROWS } from "../office-limits.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import { parseCellMargins, parseCellSpacing } from "./docx-cell-spacing.js";
import { directProperty, horizontalCells } from "./docx-horizontal-merge.js";
import { parseVMerge } from "./docx-notes.js";
import { isVisibleRow } from "./docx-row-visibility.js";
import { parseTableBorderEdge } from "./docx-styles.js";
import {
  firstVisibleBorderSummary,
  parseCellTextDirection,
  parseRawTableBorders,
  type RawTableBorders,
  rawToDocxTableBorders,
  resolveCellEffectiveBorders,
} from "./docx-table-borders.js";
import type {
  DocxBlock,
  DocxCellMediaBlock,
  DocxParagraph,
  DocxStyleDef,
  DocxTable,
  DocxTableCell,
  DocxTableFloatProps,
  DocxTableRowHeight,
  DocxTableStyleDef,
  DocxTableStyleRegion,
} from "./docx-types.js";
import {
  getXmlAttr,
  matchTagBlocks,
  normalizeHexColor,
  parseAlign,
  resolveToggle,
} from "./docx-xml.js";

function isCellMediaBlock(blk: DocxBlock): blk is DocxCellMediaBlock {
  return blk.kind === "image" || blk.kind === "shape" || blk.kind === "chart";
}

function collectCellBlocks(
  tcXml: string,
  parseNested: (xml: string) => DocxTable,
  parseBlocks: (pXml: string, cellStyleOverride?: Partial<DocxStyleDef>) => DocxBlock[],
  cellStyleOverride?: Partial<DocxStyleDef>,
) {
  const nestedTables: NonNullable<DocxTableCell["nestedTables"]> = [];
  const paragraphs: DocxParagraph[] = [];
  const media: DocxCellMediaBlock[] = [];
  for (const p of matchBalancedTags(tcXml, ["w:p", "w:tbl"])) {
    if (p.tag === "w:tbl") {
      nestedTables.push({ before: paragraphs.length, table: parseNested(p.full) });
      continue;
    }
    for (const blk of parseBlocks(p.full, cellStyleOverride)) {
      if (blk.kind === "paragraph") paragraphs.push(blk);
      else if (isCellMediaBlock(blk)) media.push(blk);
    }
  }
  return { paragraphs, media, nestedTables };
}

function parseTableLookFlags(
  tblPr: string,
  tableStyle: DocxTableStyleDef | undefined,
): { firstRow: boolean; bandRow: boolean } {
  const look = matchTagBlocks(tblPr, "w:tblLook")[0];
  if (!look) {
    return { firstRow: Boolean(tableStyle?.firstRow), bandRow: Boolean(tableStyle?.band1H) };
  }
  const frAttr = getXmlAttr(look.header, "w:firstRow")?.toLowerCase();
  const nhbAttr = getXmlAttr(look.header, "w:noHBand")?.toLowerCase();
  const valHex = getXmlAttr(look.header, "w:val");
  const mask = valHex ? Number.parseInt(valHex, 16) : Number.NaN;
  const firstRow =
    frAttr !== undefined
      ? frAttr === "1" || frAttr === "true"
      : Number.isFinite(mask)
        ? Boolean(mask & 0x0020)
        : Boolean(tableStyle?.firstRow);
  const bandRow =
    nhbAttr !== undefined
      ? nhbAttr === "0" || nhbAttr === "false"
      : Number.isFinite(mask)
        ? !(mask & 0x0200)
        : Boolean(tableStyle?.band1H);
  return { firstRow, bandRow };
}

function parseTwipsAttrOpt(header: string, attr: string): number | undefined {
  const raw = getXmlAttr(header, attr);
  if (raw === null) return undefined;
  const num = Number.parseInt(raw, 10);
  return Number.isFinite(num) ? num / 20 : undefined;
}

// OOXML uses fiftieths of a percent, or explicit percentages in strict documents.
function tableWidthRatio(tblPr: string) {
  const width = matchTagBlocks(tblPr, "w:tblW")[0];
  if (!width || getXmlAttr(width.header, "w:type") !== "pct") return;
  const raw = getXmlAttr(width.header, "w:w")?.trim() ?? "";
  const ratio = raw.endsWith("%") ? Number(raw.slice(0, -1)) / 100 : Number(raw) / 5000;
  return Number.isFinite(ratio) && ratio > 0 ? Math.min(1, ratio) : undefined;
}

function parseTableIndentPt(tblPr: string): number | undefined {
  const ind = matchTagBlocks(tblPr, "w:tblInd")[0];
  if (!ind) return undefined;
  const type = getXmlAttr(ind.header, "w:type")?.toLowerCase();
  if (type === "pct" || type === "nil") return undefined;
  return parseTwipsAttrOpt(ind.header, "w:w");
}

function parseAnchorKind(raw: string | null): "page" | "margin" | "text" | undefined {
  const lower = raw?.toLowerCase();
  if (lower === "page" || lower === "margin" || lower === "text") return lower;
  return undefined;
}

function parseTableFloatProps(tblPr: string): DocxTableFloatProps | undefined {
  const p = matchTagBlocks(tblPr, "w:tblpPr")[0];
  if (!p) return undefined;
  const xPt = parseTwipsAttrOpt(p.header, "w:tblpX") ?? 0;
  const yPt = parseTwipsAttrOpt(p.header, "w:tblpY") ?? 0;
  const horzAnchor = parseAnchorKind(getXmlAttr(p.header, "w:horzAnchor"));
  const vertAnchor = parseAnchorKind(getXmlAttr(p.header, "w:vertAnchor"));
  const leftFromTextPt = parseTwipsAttrOpt(p.header, "w:leftFromText");
  const rightFromTextPt = parseTwipsAttrOpt(p.header, "w:rightFromText");
  const topFromTextPt = parseTwipsAttrOpt(p.header, "w:topFromText");
  const bottomFromTextPt = parseTwipsAttrOpt(p.header, "w:bottomFromText");
  return {
    xPt,
    yPt,
    ...(horzAnchor ? { horzAnchor } : {}),
    ...(vertAnchor ? { vertAnchor } : {}),
    ...(leftFromTextPt !== undefined ? { leftFromTextPt } : {}),
    ...(rightFromTextPt !== undefined ? { rightFromTextPt } : {}),
    ...(topFromTextPt !== undefined ? { topFromTextPt } : {}),
    ...(bottomFromTextPt !== undefined ? { bottomFromTextPt } : {}),
  };
}

function parseRowHeight(trPr: string): DocxTableRowHeight | undefined {
  const trH = matchTagBlocks(trPr, "w:trHeight")[0];
  if (!trH) return undefined;
  const heightPt = parseTwipsAttrOpt(trH.header, "w:val");
  if (heightPt === undefined || heightPt <= 0) return undefined;
  const ruleRaw = getXmlAttr(trH.header, "w:hRule")?.toLowerCase();
  const rule: DocxTableRowHeight["rule"] =
    ruleRaw === "exact" ? "exact" : ruleRaw === "auto" ? "auto" : "atLeast";
  return { heightPt, rule };
}

function parseGridBefore(trPr: string): number {
  const gb = matchTagBlocks(trPr, "w:gridBefore")[0];
  if (!gb) return 0;
  const raw = Number.parseInt(getXmlAttr(gb.header, "w:val") ?? "0", 10);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(raw, DOCX_MAX_TABLE_COLS);
}

function parseTableHeaderFlag(trPr: string): boolean {
  const hdr = matchTagBlocks(trPr, "w:tblHeader")[0];
  if (!hdr) return false;
  const val = getXmlAttr(hdr.header, "w:val")?.toLowerCase();
  return val === undefined || val === "1" || val === "true" || val === "on";
}

function regionToRunOverride(
  region: DocxTableStyleRegion | undefined,
): Partial<DocxStyleDef> | undefined {
  if (!region) return undefined;
  const out: Partial<DocxStyleDef> = {
    ...(region.bold !== undefined ? { bold: region.bold } : {}),
    ...(region.italic !== undefined ? { italic: region.italic } : {}),
    ...(region.color ? { color: region.color } : {}),
    ...(region.fontSize !== undefined ? { fontSize: region.fontSize } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

interface TableParseCtx {
  parseNested: (xml: string) => DocxTable;
  margins?: DocxTableCell["margins"];
  parseBlocks: (pXml: string, cellStyleOverride?: Partial<DocxStyleDef>) => DocxBlock[];
  tblStyle: DocxTableStyleDef | undefined;
  tblBorderLegacy: { borderColor?: string; borderSizePt?: number };
  rawTblBorders: RawTableBorders | undefined;
  hasTblBordersTag: boolean;
  lastRowIdx: number;
  totalCols: number;
}

function resolveCellBorderFields(
  tcPr: string,
  rowIdx: number,
  colStart: number,
  colSpan: number,
  region: DocxTableStyleRegion | undefined,
  tctx: TableParseCtx,
) {
  const tcBordersBlock = matchTagBlocks(tcPr, "w:tcBorders")[0];
  const borders = resolveCellEffectiveBorders({
    tcBorders: parseRawTableBorders(tcBordersBlock?.body),
    tblBorders: tctx.rawTblBorders,
    hasTblBordersTag: tctx.hasTblBordersTag,
    hasTcBordersTag: Boolean(tcBordersBlock),
    rowIdx,
    lastRowIdx: tctx.lastRowIdx,
    colStart,
    colEnd: colStart + colSpan,
    totalCols: tctx.totalCols,
  });
  if (borders) {
    const legacy = firstVisibleBorderSummary(borders);
    return { borders, borderColor: legacy.borderColor, borderSizePt: legacy.borderSizePt };
  }
  const tcLegacy = parseTableBorderEdge(tcBordersBlock?.body ?? "");
  return {
    borders: undefined,
    borderColor:
      tcLegacy.borderColor ??
      tctx.tblBorderLegacy.borderColor ??
      region?.borderColor ??
      tctx.tblStyle?.borderColor,
    borderSizePt:
      tcLegacy.borderSizePt ??
      tctx.tblBorderLegacy.borderSizePt ??
      region?.borderSizePt ??
      tctx.tblStyle?.borderSizePt,
  };
}

function parseTableCell(
  tcXml: string,
  colSpan: number,
  rowIdx: number,
  colStart: number,
  region: DocxTableStyleRegion | undefined,
  tctx: TableParseCtx,
): DocxTableCell {
  const tcPr = directProperty(tcXml, "w:tcPr", "w:tbl");
  const shdBlock = matchTagBlocks(tcPr, "w:shd")[0];
  const explicitShading =
    normalizeHexColor(shdBlock ? getXmlAttr(shdBlock.header, "w:fill") : null) ?? undefined;
  const shading = explicitShading ?? region?.shading ?? tctx.tblStyle?.shading;
  const { borders, borderColor, borderSizePt } = resolveCellBorderFields(
    tcPr,
    rowIdx,
    colStart,
    colSpan,
    region,
    tctx,
  );
  const margins = parseCellMargins(tcPr, "w:tcMar", tctx.margins);
  const textDirection = parseCellTextDirection(tcPr);
  const vMerge = parseVMerge(tcPr);
  const { paragraphs, media, nestedTables } = collectCellBlocks(
    tcXml,
    tctx.parseNested,
    tctx.parseBlocks,
    regionToRunOverride(region),
  );
  return {
    paragraphs,
    ...(nestedTables.length ? { nestedTables } : {}),
    ...(media.length > 0 ? { media } : {}),
    colSpan,
    ...(vMerge ? { vMerge } : {}),
    ...(shading ? { shading } : {}),
    ...(borderColor ? { borderColor } : {}),
    ...(borderSizePt !== undefined ? { borderSizePt } : {}),
    ...(borders !== undefined ? { borders } : {}),
    ...(margins ? { margins } : {}),
    ...(textDirection ? { textDirection } : {}),
  };
}

function parseTableRow(
  trBody: string,
  r: number,
  gridBefore: number,
  look: { firstRow: boolean; bandRow: boolean },
  tctx: TableParseCtx,
): DocxTableCell[] {
  const isHeader = look.firstRow && r === 0;
  const isBanded = look.bandRow && (look.firstRow ? r > 0 && r % 2 === 1 : r % 2 === 1);
  const region = isHeader ? tctx.tblStyle?.firstRow : isBanded ? tctx.tblStyle?.band1H : undefined;
  let colIdx = gridBefore;
  const cells = horizontalCells(trBody).map((tc) => {
    const cell = parseTableCell(tc.body, tc.colSpan, r, colIdx, region, tctx);
    colIdx += cell.colSpan;
    return cell;
  });
  if (colIdx > DOCX_MAX_TABLE_COLS) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `DOCX table cols exceed ${DOCX_MAX_TABLE_COLS}.`);
  }
  return cells;
}

function collectParsedRows(
  trBlocks: ReturnType<typeof matchTagBlocks>,
  look: { firstRow: boolean; bandRow: boolean },
  tctx: TableParseCtx,
) {
  const rows: DocxTableCell[][] = [];
  const rowHeights: Array<DocxTableRowHeight | undefined> = [];
  const rowGridBefore: number[] = [];
  let headerRowCount = 0;
  let inLeadingHeaders = true;
  for (let r = 0; r < trBlocks.length; r++) {
    const tr = trBlocks[r];
    if (!tr) continue;
    const trPr = directProperty(tr.body, "w:trPr", "w:tc");
    const height = parseRowHeight(trPr);
    const gridBefore = parseGridBefore(trPr);
    const isTblHeader = parseTableHeaderFlag(trPr);
    const cells = parseTableRow(tr.body, r, gridBefore, look, tctx);
    if (cells.length === 0) continue;
    rows.push(cells);
    rowHeights.push(height);
    rowGridBefore.push(gridBefore);
    if (inLeadingHeaders && isTblHeader) headerRowCount += 1;
    else inLeadingHeaders = false;
  }
  return { rows, rowHeights, rowGridBefore, headerRowCount };
}

/** Parses `<w:tbl>` with alignment, `w:tblInd`, `w:tblpPr`, `w:trHeight`, `w:gridBefore`, per-side borders, and `w:textDirection`. */
export function parseDocxTable(
  tblXml: string,
  parseBlocks: (pXml: string, cellStyleOverride?: Partial<DocxStyleDef>) => DocxBlock[],
  tableStyles?: ReadonlyMap<string, DocxTableStyleDef>,
  countNested?: () => void,
): DocxTable {
  const tblPr = directProperty(tblXml, "w:tblPr", "w:tr");
  const styleId =
    getXmlAttr(matchTagBlocks(tblPr, "w:tblStyle")[0]?.header ?? "", "w:val") ?? undefined;
  const tblStyle = styleId ? tableStyles?.get(styleId) : undefined;
  const tblBordersBlock = matchTagBlocks(tblPr, "w:tblBorders")[0];
  const rawTblBorders = parseRawTableBorders(tblBordersBlock?.body);
  const tblBorderLegacy = parseTableBorderEdge(tblBordersBlock?.body ?? "");
  const look = parseTableLookFlags(tblPr, tblStyle);
  const align = parseAlign(getXmlAttr(matchTagBlocks(tblPr, "w:jc")[0]?.header ?? "", "w:val"));
  const indentPt = parseTableIndentPt(tblPr);
  const floating = parseTableFloatProps(tblPr);
  const grid = directProperty(tblXml, "w:tblGrid", "w:tr");
  const colWidths = matchTagBlocks(grid, "w:gridCol").map((col) => {
    const raw = Number.parseInt(getXmlAttr(col.header, "w:w") ?? "0", 10);
    return raw > 0 ? raw / 20 : 120;
  });
  const allRows = matchTagBlocks(tblXml, "w:tr");
  if (allRows.length > DOCX_MAX_TABLE_ROWS) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `DOCX table rows exceed ${DOCX_MAX_TABLE_ROWS}.`);
  }
  const cellSpacing = parseCellSpacing(tblPr);
  const trBlocks = allRows.filter(isVisibleRow);
  const tctx: TableParseCtx = {
    parseNested(xml) {
      countNested?.();
      return parseDocxTable(xml, parseBlocks, tableStyles, countNested);
    },
    margins: parseCellMargins(tblPr, "w:tblCellMar"),
    parseBlocks,
    tblStyle,
    tblBorderLegacy,
    rawTblBorders,
    hasTblBordersTag: Boolean(tblBordersBlock),
    lastRowIdx: Math.max(0, trBlocks.length - 1),
    totalCols: Math.max(colWidths.length, 1),
  };
  const { rows, rowHeights, rowGridBefore, headerRowCount } = collectParsedRows(
    trBlocks,
    look,
    tctx,
  );
  const tblBorders = rawToDocxTableBorders(rawTblBorders);
  return {
    kind: "table",
    widthRatio: tableWidthRatio(tblPr),
    bidiVisual: resolveToggle(tblPr, "w:bidiVisual"),
    colWidths,
    rows,
    ...(styleId ? { styleId } : {}),
    ...(look.firstRow ? { firstRow: true } : {}),
    ...(look.bandRow ? { bandRow: true } : {}),
    ...(align ? { align } : {}),
    ...(indentPt !== undefined ? { indentPt } : {}),
    ...(rowHeights.some((h) => h !== undefined) ? { rowHeights } : {}),
    ...(rowGridBefore.some((g) => g > 0) ? { rowGridBefore } : {}),
    ...(headerRowCount > 0 ? { headerRowCount } : {}),
    ...(floating ? { floating } : {}),
    cellSpacing,
    ...(tblBorders ? { borders: tblBorders } : {}),
  };
}
