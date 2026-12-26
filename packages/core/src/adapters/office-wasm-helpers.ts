import { VellumError } from "../errors.js";
import {
  DEFAULT_OOXML_WASM_THRESHOLD_BYTES,
  getOfficeWasmModule,
  parseDocxStreamWithWasm,
  parsePptxSlideWithWasm,
  parseXlsxSharedStringsWithWasm,
  parseXlsxSheetWithWasm,
  runOoxmlWithWasmFallback,
  type WasmDocxStreamBlock,
} from "../worker/office-wasm-bridge.js";
import type {
  DocxAlign,
  DocxBlock,
  DocxImageBlock,
  DocxParagraph,
  DocxRelationship,
  DocxTable,
  DocxTableCell,
} from "./docx/docx-types.js";
import { DEFAULT_RUN_STYLE } from "./docx/docx-types.js";
import { parseConditionalFormatting } from "./office-charts-omml.js";
import { XLSX_MAX_COLS, XLSX_MAX_ROWS } from "./office-limits.js";
import type { PptxSlide, PptxTextBox } from "./pptx/pptx-types.js";
import {
  collectCfWarnings,
  isColHidden,
  parseSharedStrings,
  pickCellStyleProps,
} from "./xlsx/xlsx-cols.js";
import { formatXlsxNumber, type XlsxParsedStyles } from "./xlsx/xlsx-format.js";
import type {
  XlsxCell,
  XlsxColHiddenRange,
  XlsxHiddenSummary,
  XlsxMergeRange,
  XlsxSheet,
} from "./xlsx/xlsx-types.js";

const DOCX_RICH_FEATURE_RE =
  /<(?:w:pict|w:footnoteReference|w:endnoteReference|w:numPr|w:txbxContent|v:textbox|w:gridSpan|w:vMerge|w:gridCol|w:tcPr|w:tblStyle|w:tblPr|m:f|m:rad|m:sSup|m:sSub|m:m|c:chart)\b/i;

function hasRichTableContent(xml: string): boolean {
  let cursor = 0;
  while (cursor < xml.length) {
    const start = xml.indexOf("<w:tbl", cursor);
    if (start < 0) return false;
    const end = xml.indexOf("</w:tbl>", start);
    const slice = xml.slice(start, end < 0 ? xml.length : end + 8);
    if (/<(?:w:drawing|w:hyperlink|w:pPr|w:rPr)\b/i.test(slice)) return true;
    if (end < 0) return false;
    cursor = end + 8;
  }
  return false;
}
// Route slides using features unsupported by the minimal streaming WASM parser
// straight to the full TS parser so <64KB and >=64KB render identically (#1179, #1546, #1562-#1566).
const PPTX_COMPLEX_FEATURE_RE =
  /<(?:c:chart|p:ph|a:br|a:buChar|a:buAutoNum|a:tbl|a:gridSpan|a:rowSpan|a:vMerge|a:hMerge|a:schemeClr|a:solidFill|a:gradFill|a:prstGeom|a:rPr|a:headEnd|a:tailEnd|a:extLst)\b|\b(?:hidden|flipH|flipV)\s*=\s*["'](?:1|true)["']|\b(?:algn|rot)\s*=|<a:p\b[^>]*>\s*(?:<a:endParaRPr[^>]*\/>)?\s*<\/a:p>/i;

export function parseXlsxSharedStringsWithFallback(xml: string): string[] {
  return runOoxmlWithWasmFallback(
    xml,
    (mod) => parseXlsxSharedStringsWithWasm(xml, mod),
    () => parseSharedStrings(xml),
  ).data;
}

export interface WasmXlsxSheetResult {
  sheet: XlsxSheet;
  usedCells: number;
  omittedCells: number;
  warnings: string[];
}

function mapWasmXlsxCells(
  rawCells: ReadonlyArray<import("../worker/office-wasm-bridge.js").WasmXlsxStreamCell>,
  styles: XlsxParsedStyles,
  date1904: boolean,
  colMeta: { hiddenCols: Set<number>; hiddenRanges: XlsxColHiddenRange[] },
): {
  cells: Map<string, XlsxCell>;
  hiddenCells: Map<string, XlsxCell>;
  maxRow: number;
  maxCol: number;
  usedCells: number;
} {
  const cells = new Map<string, XlsxCell>();
  const hiddenCells = new Map<string, XlsxCell>();
  let maxRow = 0;
  let maxCol = 0;
  let usedCells = 0;
  for (const rc of rawCells) {
    if (rc.row >= XLSX_MAX_ROWS || rc.col >= XLSX_MAX_COLS) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `XLSX cell "${rc.ref}" exceeds Excel row/column limits.`,
      );
    }
    const style = rc.styleIndex !== undefined ? styles.xfs[rc.styleIndex] : undefined;
    const rawNumeric = rc.rawType === "n" && rc.value ? Number(rc.value) : Number.NaN;
    const value =
      rc.rawType === "n"
        ? formatXlsxNumber(rc.value, style?.numFmtId, styles.customFormats, date1904)
        : rc.value;
    const cell: XlsxCell = {
      row: rc.row,
      col: rc.col,
      ref: rc.ref,
      value,
      rawType: rc.rawType,
      ...(Number.isFinite(rawNumeric) ? { rawNumericValue: rawNumeric } : {}),
      ...(rc.formula ? { formula: rc.formula } : {}),
      ...pickCellStyleProps(style),
    };
    if (isColHidden(colMeta.hiddenCols, colMeta.hiddenRanges, cell.col)) {
      hiddenCells.set(`${cell.row}:${cell.col}`, cell);
      continue;
    }
    cells.set(`${cell.row}:${cell.col}`, cell);
    usedCells += 1;
    maxRow = Math.max(maxRow, cell.row);
    maxCol = Math.max(maxCol, cell.col);
  }
  return { cells, hiddenCells, maxRow, maxCol, usedCells };
}

export function tryParseXlsxSheetWithWasm(
  name: string,
  xml: string,
  sharedStrings: string[],
  styles: XlsxParsedStyles,
  date1904: boolean,
  sheetCap: number,
  colMeta: {
    widths: Map<number, number>;
    widthRanges: XlsxSheet["colWidthRanges"];
    hiddenCols: Set<number>;
    hiddenRanges: XlsxColHiddenRange[];
  },
  hiddenSummary?: XlsxHiddenSummary,
): WasmXlsxSheetResult | null {
  if (!getOfficeWasmModule() || xml.length < DEFAULT_OOXML_WASM_THRESHOLD_BYTES) return null;
  const routed = runOoxmlWithWasmFallback(
    xml,
    (mod) => parseXlsxSheetWithWasm(xml, sharedStrings, sheetCap, mod),
    () => null,
  );
  if (routed.source !== "wasm" || !routed.data) return null;

  const raw = routed.data;
  const mapped = mapWasmXlsxCells(raw.cells, styles, date1904, colMeta);
  const merges: XlsxMergeRange[] = raw.merges.map((m) => ({
    startRow: m.startRow,
    startCol: m.startCol,
    endRow: m.endRow,
    endCol: m.endCol,
  }));
  let { maxRow, maxCol } = mapped;
  for (const m of merges) {
    maxRow = Math.max(maxRow, m.endRow);
    maxCol = Math.max(maxCol, m.endCol);
  }
  const hiddenRows = raw.hiddenRows?.length ? new Set(raw.hiddenRows) : null;
  if (hiddenRows && hiddenSummary) hiddenSummary.hiddenRowCount += hiddenRows.size;
  const rowHeights = raw.rowHeights?.length ? new Map(raw.rowHeights) : null;
  const conditionalRules = parseConditionalFormatting(xml);
  return {
    usedCells: mapped.usedCells,
    omittedCells: raw.omittedCellCount,
    warnings: collectCfWarnings(name, conditionalRules),
    sheet: {
      name,
      rows: Math.max(1, maxRow + 1),
      cols: Math.max(1, maxCol + 1),
      cells: mapped.cells,
      ...(mapped.hiddenCells.size > 0 ? { hiddenCells: mapped.hiddenCells } : {}),
      merges,
      colWidths: colMeta.widths,
      ...(rowHeights ? { rowHeights } : {}),
      ...(hiddenRows ? { hiddenRows } : {}),
      ...(colMeta.hiddenCols.size > 0 ? { hiddenCols: colMeta.hiddenCols } : {}),
      ...(colMeta.widthRanges?.length ? { colWidthRanges: colMeta.widthRanges } : {}),
      ...(colMeta.hiddenRanges.length > 0 ? { hiddenColRanges: colMeta.hiddenRanges } : {}),
      ...(conditionalRules.length > 0 ? { conditionalRules } : {}),
      ...(styles.dxfs?.length ? { dxfs: styles.dxfs } : {}),
      ...(raw.truncatedCells
        ? { truncatedCells: true, omittedCellCount: raw.omittedCellCount }
        : {}),
    },
  };
}

function mapDocxAlign(raw: string): DocxAlign {
  if (raw === "center" || raw === "right" || raw === "justify") return raw;
  return "left";
}

function mapWasmDocxRun(
  r: Extract<WasmDocxStreamBlock, { kind: "paragraph" }>["runs"][number],
  rels?: ReadonlyMap<string, DocxRelationship>,
) {
  const href = r.hyperlinkId ? rels?.get(r.hyperlinkId)?.target : undefined;
  return {
    text: r.text,
    ...(href ? { hyperlink: href } : {}),
    style: {
      ...DEFAULT_RUN_STYLE,
      bold: r.style.bold,
      italic: r.style.italic,
      underline: r.style.underline,
      strike: r.style.strike,
      ...(r.style.fontSize !== undefined ? { fontSize: r.style.fontSize } : {}),
      ...(r.style.color ? { color: r.style.color } : {}),
    },
  };
}

function resolveWasmImageSize(size: [number, number] | undefined): [number, number] {
  const w = size && Number.isFinite(size[0]) && size[0] > 0 ? size[0] : 360;
  const h = size && Number.isFinite(size[1]) && size[1] > 0 ? size[1] : 220;
  return [w, h];
}

function mapWasmDocxParagraph(
  block: Extract<WasmDocxStreamBlock, { kind: "paragraph" }>,
  rels?: ReadonlyMap<string, DocxRelationship>,
): DocxBlock[] {
  const out: DocxBlock[] = [];
  if (block.runs.length > 0 || block.imageRefs.length === 0) {
    const para: DocxParagraph = {
      kind: "paragraph",
      runs: block.runs.map((r) => mapWasmDocxRun(r, rels)),
      headingLevel: block.headingLevel,
      align: mapDocxAlign(block.align),
      indentLeft: block.indentLeft ?? 0,
      ...(block.firstLineIndent ? { firstLineIndent: block.firstLineIndent } : {}),
      spaceBefore: block.spaceBefore ?? 0,
      spaceAfter: block.spaceAfter ?? 6,
      defaultFontSize: 11,
    };
    out.push(para);
  }
  for (let i = 0; i < block.imageRefs.length; i++) {
    const rid = block.imageRefs[i];
    const target = rid ? rels?.get(rid)?.target : undefined;
    if (!target) continue;
    const mediaPath = target.startsWith("word/") ? target : `word/${target.replace(/^\/+/, "")}`;
    const [widthPt, heightPt] = resolveWasmImageSize(block.imageSizes?.[i]);
    const img: DocxImageBlock = { kind: "image", mediaPath, widthPt, heightPt };
    out.push(img);
  }
  return out;
}

function mapWasmDocxBlock(
  block: WasmDocxStreamBlock,
  rels?: ReadonlyMap<string, DocxRelationship>,
): DocxBlock[] {
  if (block.kind === "pageBreak") return [{ kind: "pageBreak" }];
  if (block.kind === "paragraph") return mapWasmDocxParagraph(block, rels);
  const rows: DocxTableCell[][] = block.rows.map((row) =>
    row.map((text) => ({
      paragraphs: [
        {
          kind: "paragraph" as const,
          runs: [{ text, style: { ...DEFAULT_RUN_STYLE } }],
          headingLevel: null,
          align: "left" as const,
          indentLeft: 0,
          spaceBefore: 0,
          spaceAfter: 6,
          defaultFontSize: 11,
        },
      ],
      colSpan: 1,
    })),
  );
  const table: DocxTable = {
    kind: "table",
    colWidths: [],
    rows,
  };
  return [table];
}

/**
 * Routes large DOCX `word/document.xml` bodies (including hyperlinks, drawings, `m:oMath`,
 * `w:ins`/`w:del`, and page breaks) through `vellum_core.wasm` when loaded.
 * Returns `null` when legacy VML or footnote/endnote refs require the full TS parser.
 */
export function tryParseDocxStreamWithWasm(
  title: string,
  bodyXml: string,
  rels?: ReadonlyMap<string, DocxRelationship>,
  hasStyles = false,
): DocxBlock[] | null {
  if (!getOfficeWasmModule() || bodyXml.length < DEFAULT_OOXML_WASM_THRESHOLD_BYTES) {
    return null;
  }
  if (
    DOCX_RICH_FEATURE_RE.test(bodyXml) ||
    hasRichTableContent(bodyXml) ||
    (hasStyles && /<(?:w:pStyle|w:rStyle)\b/i.test(bodyXml))
  ) {
    return null;
  }
  const routed = runOoxmlWithWasmFallback(
    bodyXml,
    (mod) => parseDocxStreamWithWasm(title, bodyXml, mod),
    () => null,
  );
  if (routed.source !== "wasm" || !routed.data) return null;
  if (routed.data.truncated) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "DOCX blocks exceed 50000.");
  }
  return routed.data.blocks.flatMap((b) => mapWasmDocxBlock(b, rels));
}

/**
 * Routes PPTX slide XML (including groups, cropped images, and connectors) through
 * `vellum_core.wasm` when loaded. Uses deck-level routing when `forceWasm` is true.
 */
export function tryParsePptxSlideWithWasm(
  slideIndex: number,
  slideXml: string,
  backgroundColor: string,
  rels?: ReadonlyMap<string, string>,
  forceWasm = false,
): PptxSlide | null {
  if (!getOfficeWasmModule()) return null;
  if (!forceWasm && slideXml.length < DEFAULT_OOXML_WASM_THRESHOLD_BYTES) return null;
  if (PPTX_COMPLEX_FEATURE_RE.test(slideXml)) return null;
  const routed = runOoxmlWithWasmFallback(
    slideXml,
    (mod) => parsePptxSlideWithWasm(slideIndex, slideXml, mod),
    () => null,
    forceWasm ? { thresholdBytes: 0 } : undefined,
  );
  if (routed.source !== "wasm" || !routed.data) return null;
  const textBoxes: PptxTextBox[] = routed.data.textBoxes.map((tb) => ({
    x: tb.x,
    y: tb.y,
    width: tb.width,
    height: tb.height,
    paragraphs: tb.paragraphs.map((text) => ({
      text,
      fontSize: 18,
      bold: false,
      color: "#111827",
      align: "left",
    })),
  }));
  const tables = routed.data.tables.map((tbl) => ({
    x: tbl.x,
    y: tbl.y,
    width: tbl.width,
    height: tbl.height,
    rows: tbl.rows,
  }));
  const images = routed.data.images.flatMap((img) => {
    const mediaPath = rels?.get(img.embedId);
    if (!mediaPath) return [];
    return [
      {
        x: img.x,
        y: img.y,
        width: img.width,
        height: img.height,
        mediaPath,
        ...(img.srcRect ? { srcRect: img.srcRect } : {}),
      },
    ];
  });
  const connectors = (routed.data.connectors ?? []).map((c) => ({
    x: c.x,
    y: c.y,
    width: c.width,
    height: c.height,
    strokeColor: c.strokeColor,
    strokeWidth: c.strokeWidth,
  }));
  const title = textBoxes[0]?.paragraphs[0]?.text ?? `Slide ${slideIndex + 1}`;
  return {
    slideIndex,
    title,
    backgroundColor,
    textBoxes,
    images,
    tables,
    ...(connectors.length > 0 ? { connectors } : {}),
  };
}
