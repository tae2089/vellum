import { VellumError } from "../../errors.js";
import { DOCX_MAX_GRID_SPAN, DOCX_MAX_TABLE_COLS, DOCX_MAX_TABLE_ROWS } from "../office-limits.js";
import { parseVMerge } from "./docx-notes.js";
import type {
  DocxBlock,
  DocxCellMediaBlock,
  DocxParagraph,
  DocxTable,
  DocxTableCell,
} from "./docx-types.js";
import { getXmlAttr, matchTagBlocks, normalizeHexColor } from "./docx-xml.js";

function isCellMediaBlock(blk: DocxBlock): blk is DocxCellMediaBlock {
  return blk.kind === "image" || blk.kind === "shape" || blk.kind === "chart";
}

function collectCellBlocks(
  tcXml: string,
  parseBlocks: (pXml: string) => DocxBlock[],
): { paragraphs: DocxParagraph[]; media: DocxCellMediaBlock[] } {
  const paragraphs: DocxParagraph[] = [];
  const media: DocxCellMediaBlock[] = [];
  for (const p of matchTagBlocks(tcXml, "w:p")) {
    for (const blk of parseBlocks(p.full)) {
      if (blk.kind === "paragraph") paragraphs.push(blk);
      else if (isCellMediaBlock(blk)) media.push(blk);
    }
  }
  return { paragraphs, media };
}

function parseTableCell(tcXml: string, parseBlocks: (pXml: string) => DocxBlock[]): DocxTableCell {
  const tcPr = matchTagBlocks(tcXml, "w:tcPr")[0]?.body ?? "";
  const spanBlock = matchTagBlocks(tcPr, "w:gridSpan")[0];
  const rawSpan = spanBlock ? (getXmlAttr(spanBlock.header, "w:val") ?? "1") : "1";
  const colSpan = Math.max(1, Number.parseInt(rawSpan, 10) || 1);
  if (colSpan > DOCX_MAX_GRID_SPAN) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `DOCX gridSpan exceeds ${DOCX_MAX_GRID_SPAN}.`);
  }
  const shdBlock = matchTagBlocks(tcPr, "w:shd")[0];
  const shading =
    normalizeHexColor(shdBlock ? getXmlAttr(shdBlock.header, "w:fill") : null) ?? undefined;
  const vMerge = parseVMerge(tcPr);
  const { paragraphs, media } = collectCellBlocks(tcXml, parseBlocks);
  return {
    paragraphs,
    ...(media.length > 0 ? { media } : {}),
    colSpan,
    ...(vMerge ? { vMerge } : {}),
    ...(shading ? { shading } : {}),
  };
}

export function parseDocxTable(
  tblXml: string,
  parseBlocks: (pXml: string) => DocxBlock[],
): DocxTable {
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
  for (const tr of trBlocks) {
    const cells = matchTagBlocks(tr.body, "w:tc").map((tc) => parseTableCell(tc.body, parseBlocks));
    if (cells.reduce((sum, cell) => sum + cell.colSpan, 0) > DOCX_MAX_TABLE_COLS) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `DOCX table cols exceed ${DOCX_MAX_TABLE_COLS}.`,
      );
    }
    if (cells.length > 0) rows.push(cells);
  }
  return { kind: "table", colWidths, rows };
}
