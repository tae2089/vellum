export interface FormattedTextLine {
  text: string;
  size: number;
  bold?: boolean;
  runs?: TextRun[];
}

export interface TextRun {
  text: string;
  bold?: boolean;
}

/** Deterministic iteration counter for linear-scaling regression tests (#1490). */
export interface ConvertScanStats {
  steps: number;
}

export const MAX_CONVERT_INPUT_CHARS = 2 * 1024 * 1024;

const ESCAPABLE_MD_CHARS = new Set(["\\", "#", "*", "_", "`"]);

function pushRun(runs: TextRun[], text: string, bold: boolean): void {
  if (!text) return;
  const last = runs.at(-1);
  if (last && Boolean(last.bold) === bold) {
    last.text += text;
  } else {
    runs.push(bold ? { text, bold: true } : { text });
  }
}

interface InlineScanIndex {
  escaped: Uint8Array;
  nextBacktick: Int32Array | null;
  nextCloseStar: Int32Array | null;
  nextCloseDStar: Int32Array | null;
  nextCloseDUnder: Int32Array | null;
  nextCloseBracket: Int32Array | null;
  nextCloseParen: Int32Array | null;
  nextSpace: Int32Array | null;
}

function isWhitespaceChar(ch: string | undefined): boolean {
  return ch !== undefined && /\s/.test(ch);
}

interface MarkerFlags {
  escaped: Uint8Array;
  hasBacktick: boolean;
  hasStar: boolean;
  hasUnder: boolean;
  hasBracket: boolean;
}

function scanInlineMarkers(line: string, stats?: ConvertScanStats): MarkerFlags {
  const n = line.length;
  const escaped = new Uint8Array(n);
  let hasBacktick = false;
  let hasStar = false;
  let hasUnder = false;
  let hasBracket = false;
  let slashes = 0;
  for (let i = 0; i < n; i++) {
    if (stats) stats.steps += 1;
    if (slashes & 1) escaped[i] = 1;
    const ch = line[i] ?? "";
    if (ch === "`") hasBacktick = true;
    else if (ch === "*") hasStar = true;
    else if (ch === "_") hasUnder = true;
    else if (ch === "[") hasBracket = true;
    slashes = ch === "\\" ? slashes + 1 : 0;
  }
  return { escaped, hasBacktick, hasStar, hasUnder, hasBracket };
}

function allocCloseArrays(n: number, flags: MarkerFlags): InlineScanIndex {
  const make = (enabled: boolean) => (enabled ? new Int32Array(n).fill(-1) : null);
  return {
    escaped: flags.escaped,
    nextBacktick: make(flags.hasBacktick),
    nextCloseStar: make(flags.hasStar),
    nextCloseDStar: make(flags.hasStar),
    nextCloseDUnder: make(flags.hasUnder),
    nextCloseBracket: make(flags.hasBracket),
    nextCloseParen: make(flags.hasBracket),
    nextSpace: make(flags.hasBracket),
  };
}

interface CloseCursorState {
  bt: number;
  cs: number;
  cds: number;
  cdu: number;
  cb: number;
  cp: number;
  sp: number;
}

function updateCloseCursors(
  line: string,
  i: number,
  idx: InlineScanIndex,
  cur: CloseCursorState,
): void {
  const ch = line[i] ?? "";
  const prevNonWs = i > 0 && !isWhitespaceChar(line[i - 1]);
  const unescaped = idx.escaped[i] === 0;
  const canClose = prevNonWs && unescaped;

  if (ch === "`") cur.bt = i;
  if (canClose && ch === "*") {
    cur.cs = i;
    if (line[i + 1] === "*") cur.cds = i;
  }
  if (canClose && ch === "_" && line[i + 1] === "_") cur.cdu = i;
  if (unescaped && ch === "]") cur.cb = i;
  if (ch === ")") cur.cp = i;
  if (isWhitespaceChar(ch)) cur.sp = i;
}

function writeCloseCursors(idx: InlineScanIndex, i: number, cur: CloseCursorState): void {
  if (idx.nextBacktick) idx.nextBacktick[i] = cur.bt;
  if (idx.nextCloseStar) idx.nextCloseStar[i] = cur.cs;
  if (idx.nextCloseDStar) idx.nextCloseDStar[i] = cur.cds;
  if (idx.nextCloseDUnder) idx.nextCloseDUnder[i] = cur.cdu;
  if (idx.nextCloseBracket) idx.nextCloseBracket[i] = cur.cb;
  if (idx.nextCloseParen) idx.nextCloseParen[i] = cur.cp;
  if (idx.nextSpace) idx.nextSpace[i] = cur.sp;
}

function buildInlineScanIndex(line: string, stats?: ConvertScanStats): InlineScanIndex {
  const idx = allocCloseArrays(line.length, scanInlineMarkers(line, stats));
  const cur: CloseCursorState = { bt: -1, cs: -1, cds: -1, cdu: -1, cb: -1, cp: -1, sp: -1 };
  for (let i = line.length - 1; i >= 0; i--) {
    if (stats) stats.steps += 1;
    updateCloseCursors(line, i, idx, cur);
    writeCloseCursors(idx, i, cur);
  }
  return idx;
}

function tryConsumeEmphasis(
  line: string,
  i: number,
  markerLen: 1 | 2,
  closeIdx: Int32Array | null,
  runs: TextRun[],
  bold: boolean,
): number {
  const after = line[i + markerLen];
  if (!after || isWhitespaceChar(after) || !closeIdx) return -1;
  const from = i + markerLen + 1;
  if (from >= line.length) return -1;
  const end = closeIdx[from] ?? -1;
  if (end < from) return -1;
  pushRun(runs, line.slice(i + markerLen, end), bold);
  return end + markerLen;
}

function tryConsumeLink(line: string, i: number, idx: InlineScanIndex, runs: TextRun[]): number {
  if (!idx.nextCloseBracket || !idx.nextCloseParen || !idx.nextSpace) return -1;
  const labelStart = i + 1;
  if (labelStart >= line.length) return -1;
  const closeBracket = idx.nextCloseBracket[labelStart] ?? -1;
  if (closeBracket <= labelStart || line[closeBracket + 1] !== "(") return -1;
  const urlStart = closeBracket + 2;
  if (urlStart >= line.length) return -1;
  const closeParen = idx.nextCloseParen[urlStart] ?? -1;
  if (closeParen < urlStart) return -1;
  const sp = idx.nextSpace[urlStart] ?? -1;
  if (sp >= urlStart && sp < closeParen) return -1;

  const label = line.slice(labelStart, closeBracket);
  const url = line.slice(urlStart, closeParen);
  if (!url || url === label) {
    pushRun(runs, label || url, false);
  } else {
    pushRun(runs, `${label} (${url})`, false);
  }
  return closeParen + 1;
}

function tryConsumeInlineToken(
  line: string,
  i: number,
  idx: InlineScanIndex,
  runs: TextRun[],
): number {
  const ch = line[i] ?? "";
  const next = line[i + 1];
  if (ch === "\\" && next && ESCAPABLE_MD_CHARS.has(next)) {
    pushRun(runs, next, false);
    return i + 2;
  }
  if (ch === "`" && idx.nextBacktick && i + 1 < line.length) {
    const end = idx.nextBacktick[i + 1] ?? -1;
    if (end > i + 1) {
      pushRun(runs, line.slice(i + 1, end), false);
      return end + 1;
    }
  }
  if (ch === "[" && idx.escaped[i] === 0) {
    const linkEnd = tryConsumeLink(line, i, idx, runs);
    if (linkEnd > i) return linkEnd;
  }
  if (line.startsWith("**", i)) {
    return tryConsumeEmphasis(line, i, 2, idx.nextCloseDStar, runs, true);
  }
  if (line.startsWith("__", i)) {
    return tryConsumeEmphasis(line, i, 2, idx.nextCloseDUnder, runs, true);
  }
  if (ch === "*") {
    return tryConsumeEmphasis(line, i, 1, idx.nextCloseStar, runs, false);
  }
  return -1;
}

function hasInlineMarker(line: string): boolean {
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? "";
    if (ch === "\\" || ch === "`" || ch === "*" || ch === "_" || ch === "[") return true;
  }
  return false;
}

/**
 * Parses inline Markdown into bold/plain runs in guaranteed O(n) time by precomputing
 * closing-marker indices, preserving code spans verbatim, multiplication operators,
 * `[label](url)` links, and CommonMark escapes (#994, #1000, #1222, #1417, #1490).
 */
export function parseInlineMarkdownRuns(line: string, stats?: ConvertScanStats): TextRun[] {
  if (!line) return [];
  if (!hasInlineMarker(line)) {
    if (stats) stats.steps += line.length;
    return [{ text: line }];
  }
  const idx = buildInlineScanIndex(line, stats);
  const runs: TextRun[] = [];
  let i = 0;
  while (i < line.length) {
    if (stats) stats.steps += 1;
    const nextIdx = tryConsumeInlineToken(line, i, idx, runs);
    if (nextIdx > i) {
      i = nextIdx;
      continue;
    }
    pushRun(runs, line[i] ?? "", false);
    i += 1;
  }
  return runs;
}

/** Strips inline Markdown markers (`**bold**`, `__bold__`, `*italic*`, `` `code` ``, `[label](url)`) preserving runs. */
export function stripInlineMarkdown(
  line: string,
  stats?: ConvertScanStats,
): {
  text: string;
  bold: boolean;
  runs: TextRun[];
} {
  const runs = parseInlineMarkdownRuns(line, stats);
  const text = runs.map((r) => r.text).join("");
  const allBold = runs.length > 0 && runs.every((r) => r.bold);
  return { text, bold: allBold, runs };
}

export interface CodeFenceMatch {
  char: "`" | "~";
  len: number;
  rest: string;
}

/** Matches a CommonMark fenced code delimiter (` ``` ` or `~~~`) with up to 3 leading spaces (#1222). */
export function matchCodeFence(raw: string): CodeFenceMatch | null {
  let i = 0;
  while (i < raw.length && i < 3 && raw[i] === " ") i += 1;
  const ch = raw[i];
  if (ch !== "`" && ch !== "~") return null;
  let end = i;
  while (end < raw.length && raw[end] === ch) end += 1;
  const len = end - i;
  if (len < 3) return null;
  return { char: ch, len, rest: raw.slice(end) };
}

/** Parses ATX headings `#` through `######` requiring whitespace after the hashes (#1222). */
export function parseMarkdownHeading(line: string): { level: number; text: string } | null {
  let level = 0;
  while (level < line.length && line[level] === "#") level += 1;
  if (level < 1 || level > 6) return null;
  if (line[level] !== " " && line[level] !== "\t") return null;
  return { level, text: line.slice(level + 1).trim() };
}

/** Font size delta above `baseSize` for heading levels 1–6 (matching #980–#1222). */
export function headingSizeDelta(level: number): number {
  switch (level) {
    case 1:
      return 9;
    case 2:
      return 5;
    case 3:
      return 3;
    case 4:
      return 2;
    case 5:
      return 1;
    default:
      return 0;
  }
}

function pushMarkdownBodyLine(
  t: string,
  baseSize: number,
  lines: FormattedTextLine[],
  stats?: ConvertScanStats,
): void {
  if (!t) {
    lines.push({ text: " ", size: baseSize * 0.6 });
    return;
  }
  const heading = parseMarkdownHeading(t);
  if (heading) {
    const parsed = stripInlineMarkdown(heading.text, stats);
    lines.push({
      text: parsed.text,
      size: baseSize + headingSizeDelta(heading.level),
      bold: true,
    });
    return;
  }
  if (t.startsWith("- ") || t.startsWith("* ")) {
    const parsed = stripInlineMarkdown(t.slice(2).trim(), stats);
    lines.push({
      text: `- ${parsed.text}`,
      size: baseSize,
      bold: parsed.bold,
      runs: [{ text: "- " }, ...parsed.runs],
    });
    return;
  }
  const parsed = stripInlineMarkdown(t, stats);
  lines.push({ text: parsed.text, size: baseSize, bold: parsed.bold, runs: parsed.runs });
}

/** Converts Markdown headings, fenced code blocks, bullets, and inline runs/links to formatted lines (#1222, #1490). */
export function convertMarkdownToFormattedLines(
  markdown: string,
  baseSize: number,
  stats?: ConvertScanStats,
): FormattedTextLine[] {
  const lines: FormattedTextLine[] = [];
  let fence: { char: "`" | "~"; len: number } | null = null;
  for (const raw of markdown.split(/\r?\n/)) {
    const m = matchCodeFence(raw);
    if (fence) {
      if (m && m.char === fence.char && m.len >= fence.len && m.rest.trim() === "") {
        fence = null;
      } else {
        const text = raw || " ";
        if (stats) stats.steps += text.length;
        lines.push({ text, size: baseSize, bold: false, runs: [{ text }] });
      }
      continue;
    }
    if (m && (m.char !== "`" || !m.rest.includes("`"))) {
      fence = { char: m.char, len: m.len };
      continue;
    }
    pushMarkdownBodyLine(raw.trim(), baseSize, lines, stats);
  }
  return lines;
}
