import { decodeXmlNumericEntity } from "./xml-entities.js";

export interface TextRun {
  text: string;
  bold?: boolean;
}

export interface FormattedTextLine {
  text: string;
  size: number;
  bold?: boolean;
  runs?: TextRun[];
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

/** Decodes named HTML entities and numeric character references via the shared XML validator (#802, #990, #1333). */
export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      return decodeXmlNumericEntity(Number.parseInt(entity.slice(2), 16));
    }
    if (entity.startsWith("#")) {
      return decodeXmlNumericEntity(Number.parseInt(entity.slice(1), 10));
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

const ESCAPABLE_MD_CHARS = new Set(["\\", "#", "*", "_", "`"]);

function isEscapedAt(line: string, index: number): boolean {
  let slashes = 0;
  for (let k = index - 1; k >= 0 && line[k] === "\\"; k--) slashes += 1;
  return slashes % 2 === 1;
}

function readInlineCodeEnd(line: string, start: number): number {
  return line.indexOf("`", start + 1);
}

function readEmphasisEnd(line: string, start: number, marker: string): number {
  const after = line[start + marker.length];
  if (!after || /\s/.test(after)) return -1;
  let from = start + marker.length + 1;
  while (from <= line.length - marker.length) {
    const end = line.indexOf(marker, from);
    if (end < 0) return -1;
    const prev = line[end - 1];
    if (prev && !/\s/.test(prev) && !isEscapedAt(line, end)) return end;
    from = end + 1;
  }
  return -1;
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

function tryConsumeInlineToken(line: string, i: number, runs: TextRun[]): number {
  const ch = line[i] ?? "";
  const next = line[i + 1];
  if (ch === "\\" && next && ESCAPABLE_MD_CHARS.has(next)) {
    pushRun(runs, next, false);
    return i + 2;
  }
  if (ch === "`") {
    const end = readInlineCodeEnd(line, i);
    if (end > i + 1) {
      pushRun(runs, line.slice(i + 1, end), false);
      return end + 1;
    }
  }
  if (line.startsWith("**", i) || line.startsWith("__", i)) {
    const end = readEmphasisEnd(line, i, line.slice(i, i + 2));
    if (end > i + 2) {
      pushRun(runs, line.slice(i + 2, end), true);
      return end + 2;
    }
  }
  if (ch === "*") {
    const end = readEmphasisEnd(line, i, "*");
    if (end > i + 1) {
      pushRun(runs, line.slice(i + 1, end), false);
      return end + 1;
    }
  }
  return -1;
}

/**
 * Parses inline Markdown into bold/plain runs while preserving code spans verbatim
 * (e.g. `` `a*b*c` ``), multiplication operators (`2 * 3 * 4`), and CommonMark escapes (#994, #1000, #1417).
 */
export function parseInlineMarkdownRuns(line: string): TextRun[] {
  const runs: TextRun[] = [];
  let i = 0;
  while (i < line.length) {
    const nextIdx = tryConsumeInlineToken(line, i, runs);
    if (nextIdx > i) {
      i = nextIdx;
      continue;
    }
    pushRun(runs, line[i] ?? "", false);
    i += 1;
  }
  return runs;
}

/** Strips inline Markdown markers (`**bold**`, `__bold__`, `*italic*`, `` `code` ``) preserving runs (#802, #994, #1000). */
export function stripInlineMarkdown(line: string): {
  text: string;
  bold: boolean;
  runs: TextRun[];
} {
  const runs = parseInlineMarkdownRuns(line);
  const text = runs.map((r) => r.text).join("");
  const allBold = runs.length > 0 && runs.every((r) => r.bold);
  return { text, bold: allBold, runs };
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
  if (lastSpace > 0) {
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
  for (let i = 0; i < csv.length; i++) {
    i = stepCsvChar(csv, i, st);
  }
  flushCsvRow(st);
  return st.rows;
}
