import { VellumError } from "../../errors.js";
import { DOCX_MAX_GRID_SPAN, DOCX_MAX_TABLE_COLS, DOCX_MAX_TABLE_ROWS } from "../office-limits.js";
import { parseVMerge } from "./docx-notes.js";
import { parseTableBorderEdge } from "./docx-styles.js";
import type {
  DocxBlock,
  DocxCellMediaBlock,
  DocxParagraph,
  DocxStyleDef,
  DocxTable,
  DocxTableCell,
  DocxTableStyleDef,
  DocxTableStyleRegion,
} from "./docx-types.js";
import { getXmlAttr, matchTagBlocks, normalizeHexColor } from "./docx-xml.js";

function isCellMediaBlock(blk: DocxBlock): blk is DocxCellMediaBlock {
  return blk.kind === "image" || blk.kind === "shape" || blk.kind === "chart";
}

function collectCellBlocks(
  tcXml: string,
  parseBlocks: (pXml: string, cellStyleOverride?: Partial<DocxStyleDef>) => DocxBlock[],
  cellStyleOverride?: Partial<DocxStyleDef>,
): { paragraphs: DocxParagraph[]; media: DocxCellMediaBlock[] } {
  const paragraphs: DocxParagraph[] = [];
  const media: DocxCellMediaBlock[] = [];
  for (const p of matchTagBlocks(tcXml, "w:p")) {
    for (const blk of parseBlocks(p.full, cellStyleOverride)) {
      if (blk.kind === "paragraph") paragraphs.push(blk);
      else if (isCellMediaBlock(blk)) media.push(blk);
    }
  }
  return { paragraphs, media };
}

function parseTableLookFlags(
  tblPr: string,
  tableStyle: DocxTableStyleDef | undefined,
): { firstRow: boolean; bandRow: boolean } {
  const look = matchTagBlocks(tblPr, "w:tblLook")[0];
  if (!look) {
    return {
      firstRow: Boolean(tableStyle?.firstRow),
      bandRow: Boolean(tableStyle?.band1H),
    };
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

function parseTableCell(
  tcXml: string,
  parseBlocks: (pXml: string, cellStyleOverride?: Partial<DocxStyleDef>) => DocxBlock[],
  region: DocxTableStyleRegion | undefined,
  tblStyle: DocxTableStyleDef | undefined,
  tblBorder: { borderColor?: string; borderSizePt?: number },
): DocxTableCell {
  const tcPr = matchTagBlocks(tcXml, "w:tcPr")[0]?.body ?? "";
  const spanBlock = matchTagBlocks(tcPr, "w:gridSpan")[0];
  const rawSpan = spanBlock ? (getXmlAttr(spanBlock.header, "w:val") ?? "1") : "1";
  const colSpan = Math.max(1, Number.parseInt(rawSpan, 10) || 1);
  if (colSpan > DOCX_MAX_GRID_SPAN) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `DOCX gridSpan exceeds ${DOCX_MAX_GRID_SPAN}.`);
  }
  const shdBlock = matchTagBlocks(tcPr, "w:shd")[0];
  const explicitShading =
    normalizeHexColor(shdBlock ? getXmlAttr(shdBlock.header, "w:fill") : null) ?? undefined;
  const shading = explicitShading ?? region?.shading ?? tblStyle?.shading;
  const tcBorder = parseTableBorderEdge(matchTagBlocks(tcPr, "w:tcBorders")[0]?.body ?? "");
  const borderColor =
    tcBorder.borderColor ?? tblBorder.borderColor ?? region?.borderColor ?? tblStyle?.borderColor;
  const borderSizePt =
    tcBorder.borderSizePt ??
    tblBorder.borderSizePt ??
    region?.borderSizePt ??
    tblStyle?.borderSizePt;
  const vMerge = parseVMerge(tcPr);
  const { paragraphs, media } = collectCellBlocks(tcXml, parseBlocks, regionToRunOverride(region));
  return {
    paragraphs,
    ...(media.length > 0 ? { media } : {}),
    colSpan,
    ...(vMerge ? { vMerge } : {}),
    ...(shading ? { shading } : {}),
    ...(borderColor ? { borderColor } : {}),
    ...(borderSizePt !== undefined ? { borderSizePt } : {}),
  };
}

function parseTableRow(
  trBody: string,
  r: number,
  look: { firstRow: boolean; bandRow: boolean },
  parseBlocks: (pXml: string, cellStyleOverride?: Partial<DocxStyleDef>) => DocxBlock[],
  tblStyle: DocxTableStyleDef | undefined,
  tblBorder: { borderColor?: string; borderSizePt?: number },
): DocxTableCell[] {
  const isHeader = look.firstRow && r === 0;
  const isBanded = look.bandRow && (look.firstRow ? r > 0 && r % 2 === 1 : r % 2 === 1);
  const region = isHeader ? tblStyle?.firstRow : isBanded ? tblStyle?.band1H : undefined;
  const cells = matchTagBlocks(trBody, "w:tc").map((tc) =>
    parseTableCell(tc.body, parseBlocks, region, tblStyle, tblBorder),
  );
  if (cells.reduce((sum, cell) => sum + cell.colSpan, 0) > DOCX_MAX_TABLE_COLS) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `DOCX table cols exceed ${DOCX_MAX_TABLE_COLS}.`);
  }
  return cells;
}

/** Parses `<w:tbl>` applying `w:tblStyle`, `w:tblStylePr firstRow/band1H`, and `w:tblBorders`/`w:tcBorders` (#1596). */
export function parseDocxTable(
  tblXml: string,
  parseBlocks: (pXml: string, cellStyleOverride?: Partial<DocxStyleDef>) => DocxBlock[],
  tableStyles?: ReadonlyMap<string, DocxTableStyleDef>,
): DocxTable {
  const tblPr = matchTagBlocks(tblXml, "w:tblPr")[0]?.body ?? "";
  const styleBlock = matchTagBlocks(tblPr, "w:tblStyle")[0];
  const styleId = styleBlock ? (getXmlAttr(styleBlock.header, "w:val") ?? undefined) : undefined;
  const tblStyle = styleId ? tableStyles?.get(styleId) : undefined;
  const tblBorder = parseTableBorderEdge(matchTagBlocks(tblPr, "w:tblBorders")[0]?.body ?? "");
  const look = parseTableLookFlags(tblPr, tblStyle);
  const grid = matchTagBlocks(tblXml, "w:tblGrid")[0]?.body ?? "";
  const colWidths = matchTagBlocks(grid, "w:gridCol").map((col) => {
    const raw = Number.parseInt(getXmlAttr(col.header, "w:w") ?? "0", 10);
    return raw > 0 ? raw / 20 : 120;
  });
  const trBlocks = matchTagBlocks(tblXml, "w:tr");
  if (trBlocks.length > DOCX_MAX_TABLE_ROWS) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `DOCX table rows exceed ${DOCX_MAX_TABLE_ROWS}.`);
  }
  const rows: DocxTableCell[][] = [];
  for (let r = 0; r < trBlocks.length; r++) {
    const tr = trBlocks[r];
    if (!tr) continue;
    const cells = parseTableRow(tr.body, r, look, parseBlocks, tblStyle, tblBorder);
    if (cells.length > 0) rows.push(cells);
  }
  return {
    kind: "table",
    colWidths,
    rows,
    ...(styleId ? { styleId } : {}),
    ...(look.firstRow ? { firstRow: true } : {}),
    ...(look.bandRow ? { bandRow: true } : {}),
  };
}
