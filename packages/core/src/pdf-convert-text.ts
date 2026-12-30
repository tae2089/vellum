import type { EmbeddedTtfMetrics } from "./adapters/docx/docx-pdf-font.js";
import {
  type ConvertScanStats,
  type FormattedTextLine,
  parseInlineMarkdownRuns,
  stripInlineMarkdown,
  type TextRun,
} from "./pdf-convert-inline.js";
import { helveticaWidth1000 } from "./pdf-helvetica-width.js";
import { decodeXmlNumericEntity } from "./xml-entities.js";

export type { ConvertScanStats, FormattedTextLine, TextRun };
export { parseInlineMarkdownRuns, stripInlineMarkdown };

export interface DecodeHtmlEntitiesOptions {
  /** Keep invalid numeric character references verbatim instead of replacing with `U+FFFD` (#1220). */
  preserveInvalidNumeric?: boolean;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "(c)",
  reg: "(R)",
  trade: "(TM)",
  mdash: "-",
  ndash: "-",
  hellip: "...",
};

function isValidXmlCodePoint(codePoint: number): boolean {
  return (
    Number.isInteger(codePoint) &&
    codePoint >= 0 &&
    codePoint <= 0x10ffff &&
    !(codePoint >= 0xd800 && codePoint <= 0xdfff) &&
    codePoint !== 0xfffe &&
    codePoint !== 0xffff &&
    (codePoint >= 0x20 || codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d)
  );
}

function decodeNumericEntity(full: string, entity: string, preserveInvalid: boolean): string {
  const isHex = entity.startsWith("#x") || entity.startsWith("#X");
  const code = Number.parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
  if (preserveInvalid) return isValidXmlCodePoint(code) ? String.fromCodePoint(code) : full;
  return decodeXmlNumericEntity(code);
}

/**
 * Decodes named HTML entities and numeric character references via the shared XML validator (#802, #990, #1333).
 * When `preserveInvalidNumeric` is enabled, invalid numeric refs stay literal text instead of `U+FFFD` (#1220).
 */
export function decodeHtmlEntities(input: string, options?: DecodeHtmlEntitiesOptions): string {
  const preserveInvalid = Boolean(options?.preserveInvalidNumeric);
  return input.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith("#")) return decodeNumericEntity(full, entity, preserveInvalid);
    return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

function pushRun(runs: TextRun[], text: string, bold: boolean): void {
  if (!text) return;
  const last = runs.at(-1);
  if (last && Boolean(last.bold) === bold) {
    last.text += text;
  } else {
    runs.push(bold ? { text, bold: true } : { text });
  }
}

/** Advance in the PDF font's 1000-unit coordinate space. */
export type PdfGlyphAdvance = (char: string, bold: boolean) => number;

export function createPdfGlyphAdvance(ttf: EmbeddedTtfMetrics | null): PdfGlyphAdvance {
  if (!ttf) return (char, bold) => helveticaWidth1000(char.charCodeAt(0), bold);
  const fallback = ttf.cmap.get(0x3f);
  return (char) => {
    const gid = ttf.cmap.get(char.codePointAt(0) ?? 0x3f) ?? fallback;
    // The CID font's /DW is 1000 for a missing glyph without a replacement glyph.
    return gid === undefined ? 1000 : ttf.getAdvanceWidth1000(gid);
  };
}

interface LineRange {
  start: number;
  end: number;
}

function wrapLineRanges(
  runs: readonly TextRun[],
  full: string,
  widthLimit: number,
  glyphAdvance: PdfGlyphAdvance,
): LineRange[] {
  const ranges: LineRange[] = [];
  let offset = 0;
  let start = 0;
  let width = 0;
  let lastSpace = -1;
  let widthThroughSpace = 0;
  let lastNonWhitespace = -1;
  const pushLine = (end: number) => {
    ranges.push({ start, end: start + full.slice(start, end).trimEnd().length });
  };
  const appendGlyph = (char: string, advance: number) => {
    while (offset > start && width + advance > widthLimit) {
      if (lastSpace > start && char !== " ") {
        pushLine(lastSpace);
        start = lastSpace + 1;
        width -= widthThroughSpace;
      } else {
        pushLine(offset);
        start = offset + (char === " " ? 1 : 0);
        width = 0;
      }
      lastSpace = -1;
    }
    if (offset >= start) {
      width += advance;
      if (char === " " && lastNonWhitespace >= start) {
        lastSpace = offset;
        widthThroughSpace = width;
      }
      if (char.trim()) lastNonWhitespace = offset;
    }
    offset += char.length;
  };
  for (const run of runs) {
    const bold = Boolean(run.bold);
    for (const char of run.text) appendGlyph(char, glyphAdvance(char, bold));
  }
  if (offset > start || ranges.length === 0) pushLine(offset);
  return ranges;
}

/** Wraps styled text using the same glyph advances as the PDF text operators. */
export function wrapRunsToWidth(
  runs: readonly TextRun[],
  fontSize: number,
  maxWidthPt: number,
  glyphAdvance: PdfGlyphAdvance,
): TextRun[][] {
  const full = runs.map((run) => run.text).join("");
  const ranges = wrapLineRanges(
    runs,
    full,
    Math.max(2000, (maxWidthPt / fontSize) * 1000),
    glyphAdvance,
  );
  if (ranges.length === 1 && runs.length > 0) return [runs.map((run) => ({ ...run }))];

  let index = 0;
  let offset = 0;
  return ranges.map(({ start, end }) => {
    const line: TextRun[] = [];
    while (index < runs.length && offset < end) {
      const run = runs[index];
      const runEnd = offset + run.text.length;
      const from = Math.max(start, offset) - offset;
      const to = Math.min(end, runEnd) - offset;
      if (from < to) pushRun(line, run.text.slice(from, to), Boolean(run.bold));
      if (end < runEnd) break;
      offset = runEnd;
      index++;
    }
    return line;
  });
}

interface CsvState {
  rows: string[][];
  row: string[];
  cell: string;
  inQuotes: boolean;
  wasQuoted: boolean;
  rowHasExplicitDelimiter: boolean;
}

function finalizeCsvCell(st: CsvState): void {
  st.row.push(st.wasQuoted ? st.cell : st.cell.trim());
  st.cell = "";
  st.wasQuoted = false;
}

function flushCsvRow(st: CsvState): void {
  finalizeCsvCell(st);
  // Keep explicit delimiter-only blank rows (e.g. ",") and quoted-whitespace rows,
  // while skipping trailing empty EOF newlines (#997).
  if (st.rowHasExplicitDelimiter || st.row.some((c) => c.length > 0)) {
    st.rows.push(st.row);
  }
  st.row = [];
  st.rowHasExplicitDelimiter = false;
}

function stepCsvChar(csv: string, i: number, st: CsvState): number {
  const ch = csv[i] ?? "";
  if (st.inQuotes) {
    if (ch === '"' && csv[i + 1] === '"') {
      st.cell += '"';
      return i + 1;
    }
    if (ch === '"') st.inQuotes = false;
    else st.cell += ch;
    return i;
  }
  if (ch === '"') {
    st.inQuotes = true;
    st.wasQuoted = true;
  } else if (ch === ",") {
    st.rowHasExplicitDelimiter = true;
    finalizeCsvCell(st);
  } else if (ch === "\n" || ch === "\r") {
    flushCsvRow(st);
    return ch === "\r" && csv[i + 1] === "\n" ? i + 1 : i;
  } else {
    st.cell += ch;
  }
  return i;
}

/** Parses RFC 4180 CSV preserving quoted whitespace and explicit blank delimiter rows (#802, #997). */
export function parseCsvRows(csv: string): string[][] {
  const st: CsvState = {
    rows: [],
    row: [],
    cell: "",
    inQuotes: false,
    wasQuoted: false,
    rowHasExplicitDelimiter: false,
  };
  // Skip the file signature before parsing the first field's quotes.
  for (let i = csv.startsWith("\uFEFF") ? 1 : 0; i < csv.length; i++) {
    i = stepCsvChar(csv, i, st);
  }
  flushCsvRow(st);
  return st.rows;
}
