export interface FormattedTextLine {
  text: string;
  size: number;
  bold?: boolean;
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

/** Decodes named and numeric HTML character entities (#802). */
export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const cp = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : full;
    }
    if (entity.startsWith("#")) {
      const cp = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : full;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

/** Strips inline Markdown markers (`**bold**`, `__bold__`, `*italic*`, `` `code` ``) and detects bold lines (#802). */
export function stripInlineMarkdown(line: string): { text: string; bold: boolean } {
  const hasBold = /\*\*[^*]+\*\*|__[^_]+__/.test(line);
  const text = line
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1");
  return { text, bold: hasBold };
}

function estimateCharWidth(ch: string, fontSize: number): number {
  const code = ch.charCodeAt(0);
  if (code > 0xff) return fontSize * 0.98;
  if ("il.,:;!'|".includes(ch)) return fontSize * 0.28;
  if ("mwMW@".includes(ch)) return fontSize * 0.82;
  return fontSize * 0.54;
}

function widthOfString(s: string, fontSize: number): number {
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

/** Wraps text (including CJK & long unbroken tokens) to fit `maxWidthPt` (#802). */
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

interface CsvState {
  rows: string[][];
  row: string[];
  cell: string;
  inQuotes: boolean;
}

function flushCsvRow(st: CsvState): void {
  st.row.push(st.cell.trim());
  st.cell = "";
  if (st.row.some((c) => c.length > 0)) st.rows.push(st.row);
  st.row = [];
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
  if (ch === '"') st.inQuotes = true;
  else if (ch === ",") {
    st.row.push(st.cell.trim());
    st.cell = "";
  } else if (ch === "\n" || ch === "\r") {
    flushCsvRow(st);
    return ch === "\r" && csv[i + 1] === "\n" ? i + 1 : i;
  } else {
    st.cell += ch;
  }
  return i;
}

/** Parses RFC 4180 CSV text handling quoted fields, escaped quotes, and embedded newlines (#802). */
export function parseCsvRows(csv: string): string[][] {
  const st: CsvState = { rows: [], row: [], cell: "", inQuotes: false };
  for (let i = 0; i < csv.length; i++) {
    i = stepCsvChar(csv, i, st);
  }
  flushCsvRow(st);
  return st.rows;
}
