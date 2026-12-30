import {
  type ConvertScanStats,
  type FormattedTextLine,
  parseInlineMarkdownRuns,
  stripInlineMarkdown,
  type TextRun,
} from "./pdf-convert-inline.js";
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

/**
 * Helvetica glyph advance approximations (in 1000-unit em fractions) so uppercase ASCII
 * lines (`A`, `X`, `W`, `M`, ...) wrap accurately inside PDF page margins (#999).
 */
export function estimateCharWidth(ch: string, fontSize: number): number {
  const code = ch.charCodeAt(0);
  if (code > 0xff) return fontSize * 1.0;
  if ("WM".includes(ch)) return fontSize * (ch === "W" ? 0.96 : 0.86);
  if ("@m%".includes(ch)) return fontSize * 0.88;
  if ("QGOCDHNRU".includes(ch)) return fontSize * 0.78;
  if ("ABEKPVXYZ".includes(ch)) return fontSize * 0.72;
  if ("FLSTJ".includes(ch)) return fontSize * 0.62;
  if ("w".includes(ch)) return fontSize * 0.76;
  if ("il.,:;!'|Ijtfr".includes(ch)) return fontSize * 0.34;
  if (code >= 0x41 && code <= 0x5a) return fontSize * 0.72;
  return fontSize * 0.58;
}

export function widthOfString(s: string, fontSize: number): number {
  let w = 0;
  for (const c of s) w += estimateCharWidth(c, fontSize);
  return w;
}

function breakLineAtLimit(cur: string, ch: string): { head: string; tail: string } {
  const lastSpace = ch === " " ? -1 : cur.lastIndexOf(" ");
  if (lastSpace > 0 && cur.slice(0, lastSpace).trim().length > 0) {
    return { head: cur.slice(0, lastSpace).trimEnd(), tail: cur.slice(lastSpace + 1) + ch };
  }
  return { head: cur.trimEnd(), tail: ch === " " ? "" : ch };
}

/** Wraps text (including CJK & long uppercase tokens) to fit `maxWidthPt` (#802, #999). */
export function wrapTextToWidth(text: string, fontSize: number, maxWidthPt: number): string[] {
  if (!text) return [""];
  const limit = Math.max(fontSize * 2, maxWidthPt);
  const lines: string[] = [];
  let cur = "";
  let curW = 0;

  for (const ch of text) {
    const w = estimateCharWidth(ch, fontSize);
    if (curW + w > limit && cur.length > 0) {
      const split = breakLineAtLimit(cur, ch);
      lines.push(split.head);
      cur = split.tail;
      curW = widthOfString(cur, fontSize);
      continue;
    }
    cur += ch;
    curW += w;
  }
  if (cur.length > 0 || lines.length === 0) lines.push(cur.trimEnd());
  return lines;
}

/** Splits inline `TextRun[]` along the line breaks produced by `wrapTextToWidth` (#1000). */
export function wrapRunsToWidth(
  runs: readonly TextRun[],
  fontSize: number,
  maxWidthPt: number,
): TextRun[][] {
  const full = runs.map((r) => r.text).join("");
  const wrapped = wrapTextToWidth(full, fontSize, maxWidthPt);
  if (wrapped.length === 1 && runs.length > 0) return [runs.map((r) => ({ ...r }))];
  const perCharBold: boolean[] = [];
  for (const r of runs) {
    for (let k = 0; k < r.text.length; k++) perCharBold.push(Boolean(r.bold));
  }
  let pos = 0;
  return wrapped.map((line) => {
    while (pos < full.length && full[pos] === " " && !line.startsWith(" ")) pos += 1;
    const out: TextRun[] = [];
    for (let k = 0; k < line.length; k++) {
      pushRun(out, line[k] ?? "", perCharBold[pos + k] ?? false);
    }
    pos += line.length;
    return out;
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
