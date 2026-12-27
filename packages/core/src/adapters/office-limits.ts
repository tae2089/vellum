import { VellumError } from "../errors.js";

export const XLSX_MAX_ROWS = 1_048_576;
export const XLSX_MAX_COLS = 16_384;
export const XLSX_MAX_SHEETS = 256;
export const XLSX_MAX_TOTAL_CELLS = 200_000;
export const XLSX_MAX_MERGES_PER_SHEET = 20_000;
export const XLSX_MAX_MERGE_SPAN_CELLS = 50_000;
/** Per-sheet cap on total effective merged cell span (after deduplication and single-span capping, #1392). */
export const XLSX_MAX_TOTAL_MERGED_CELLS_PER_SHEET = 200_000;
/** Maximum XLSX number format code length per Excel specification (#1388). */
export const XLSX_MAX_NUMFMT_LENGTH = 255;
/** Maximum integer placeholder digit count per format section (#1388). */
export const XLSX_MAX_NUMFMT_INT_DIGITS = 30;
/** Maximum fractional placeholder digit count per format section (#1388). */
export const XLSX_MAX_NUMFMT_FRAC_DIGITS = 30;
/** Maximum extra blank pages added by drawing/image/chart anchors beyond content (#1391). */
export const XLSX_MAX_ANCHOR_EMPTY_PAGES = 10;

export const DOCX_MAX_GRID_SPAN = 64;
export const DOCX_MAX_TABLE_COLS = 64;
export const DOCX_MAX_TABLE_ROWS = 10_000;
export const DOCX_MAX_TABLES = 2_000;
export const DOCX_MAX_BLOCKS = 50_000;

/**
 * Shared XML nesting depth limit enforced across DOCX, PPTX, math (OMML),
 * and chart parsing (#1289).
 */
export const OFFICE_MAX_XML_DEPTH = 128;

/** Alias kept for callers importing the legacy DOCX-specific constant name. */
export const DOCX_MAX_XML_DEPTH = OFFICE_MAX_XML_DEPTH;

/** Throws `DOCUMENT_OPEN_FAILED` when XML nesting depth exceeds the shared cap (#1289). */
export function assertOfficeXmlDepth(depth: number, maxDepth = OFFICE_MAX_XML_DEPTH): void {
  if (depth > maxDepth) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `XML nesting depth exceeds safety limit (${maxDepth}).`,
    );
  }
}
