import type { PptxRun, PptxTable, PptxTextBox } from "./pptx-types.js";

export interface PptxPositionedRun {
  text: string;
  x: number;
  width: number;
  fontSize: number;
  bold: boolean;
  italic?: boolean;
  color: string;
}

export interface PptxLaidOutLine {
  x: number;
  y: number;
  width: number;
  height: number;
  runs: PptxPositionedRun[];
  text: string;
  listMarker?: string;
  markerX?: number;
  softWrap?: boolean;
  droppedSpaceBefore?: boolean;
}

function isCjk(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x3000 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

export function estimatePptxTextWidth(text: string, fontSize: number, bold: boolean): number {
  let width = 0;
  for (const ch of text) {
    if (ch === "\n") continue;
    if (ch === "\t") {
      width += fontSize * 1.6;
      continue;
    }
    const code = ch.codePointAt(0) ?? 32;
    if (isCjk(code)) width += fontSize * 0.96;
    else if (ch === " ") width += fontSize * 0.3;
    else width += fontSize * 0.56;
  }
  return bold ? width * 1.06 : width;
}

function tokenizeWrap(text: string): string[] {
  const tokens: string[] = [];
  let word = "";
  const flush = () => {
    if (word) {
      tokens.push(word);
      word = "";
    }
  };
  for (const ch of text) {
    if (ch === "\n" || ch === " " || ch === "\t") {
      flush();
      tokens.push(ch);
      continue;
    }
    if (isCjk(ch.codePointAt(0) ?? 32)) {
      flush();
      tokens.push(ch);
      continue;
    }
    word += ch;
    if (ch === "-") flush();
  }
  flush();
  return tokens;
}

interface ParaWrapState {
  lines: Array<{
    runs: PptxPositionedRun[];
    width: number;
    maxFont: number;
    softWrap?: boolean;
    droppedSpaceBefore?: boolean;
  }>;
  curRuns: PptxPositionedRun[];
  curX: number;
  maxFont: number;
  maxWidth: number;
  curSoftWrap: boolean;
  curDroppedSpace: boolean;
}

function flushParaLine(st: ParaWrapState): void {
  if (st.curRuns.length === 0) return;
  st.lines.push({
    runs: st.curRuns,
    width: st.curX,
    maxFont: st.maxFont,
    ...(st.curSoftWrap ? { softWrap: true } : {}),
    ...(st.curDroppedSpace ? { droppedSpaceBefore: true } : {}),
  });
  st.curRuns = [];
  st.curX = 0;
  st.maxFont = 0;
  st.curSoftWrap = false;
  st.curDroppedSpace = false;
}

function pushFragment(st: ParaWrapState, text: string, width: number, run: PptxRun): void {
  if (!text) return;
  const last = st.curRuns.at(-1);
  if (
    last &&
    last.fontSize === run.fontSize &&
    last.bold === run.bold &&
    last.italic === run.italic &&
    last.color === run.color
  ) {
    last.text += text;
    last.width += width;
  } else {
    st.curRuns.push({
      text,
      x: st.curX,
      width,
      fontSize: run.fontSize,
      bold: run.bold,
      ...(run.italic ? { italic: true } : {}),
      color: run.color,
    });
  }
  st.curX += width;
  st.maxFont = Math.max(st.maxFont, run.fontSize);
}

function breakLongToken(st: ParaWrapState, token: string, run: PptxRun): void {
  let buf = "";
  let bufW = 0;
  for (const ch of token) {
    const chW = estimatePptxTextWidth(ch, run.fontSize, run.bold);
    if (st.curX + bufW + chW > st.maxWidth && (st.curRuns.length > 0 || buf.length > 0)) {
      pushFragment(st, buf, bufW, run);
      flushParaLine(st);
      st.curSoftWrap = true;
      buf = "";
      bufW = 0;
    }
    buf += ch;
    bufW += chW;
  }
  pushFragment(st, buf, bufW, run);
}

function processPptxWrapToken(st: ParaWrapState, token: string, run: PptxRun): void {
  if (token === "\n") {
    if (st.curRuns.length > 0) flushParaLine(st);
    else st.lines.push({ runs: [], width: 0, maxFont: run.fontSize });
    return;
  }
  const w = estimatePptxTextWidth(token, run.fontSize, run.bold);
  if (st.curX + w > st.maxWidth && st.curRuns.length > 0) {
    flushParaLine(st);
    st.curSoftWrap = true;
    if (token === " ") {
      st.curDroppedSpace = true;
      return;
    }
  }
  if (w > st.maxWidth && token.length > 1) breakLongToken(st, token, run);
  else pushFragment(st, token, w, run);
}

function wrapPptxRuns(runs: PptxRun[], maxWidth: number, fallbackFont: number) {
  const st: ParaWrapState = {
    lines: [],
    curRuns: [],
    curX: 0,
    maxFont: 0,
    maxWidth: Number.isFinite(maxWidth) ? Math.max(24, maxWidth) : Number.POSITIVE_INFINITY,
    curSoftWrap: false,
    curDroppedSpace: false,
  };
  for (const run of runs) {
    for (const token of tokenizeWrap(run.text)) processPptxWrapToken(st, token, run);
  }
  flushParaLine(st);
  if (st.lines.length === 0) st.lines.push({ runs: [], width: 0, maxFont: fallbackFont });
  return st.lines;
}

function pushParagraphLines(
  para: PptxTextBox["paragraphs"][number],
  innerX: number,
  innerW: number,
  cursorY: number,
  out: PptxLaidOutLine[],
  noWrap = false,
): number {
  const hasMarker = Boolean(para.listMarker);
  const markerOffset = hasMarker
    ? Math.max(14, estimatePptxTextWidth(`${para.listMarker} `, para.fontSize, false))
    : 0;
  const textLeft =
    innerX + Math.max(Math.max(0, para.marginLeft ?? 0), hasMarker ? markerOffset : 0);
  const markerX = hasMarker ? Math.max(innerX, textLeft - markerOffset) : innerX;
  const availW = noWrap ? Number.POSITIVE_INFINITY : Math.max(24, innerW - (textLeft - innerX));
  if (!para.text && (!para.runs || para.runs.length === 0)) {
    return cursorY + para.fontSize * 1.35;
  }
  const runs: PptxRun[] = para.runs?.length
    ? para.runs
    : [{ text: para.text, fontSize: para.fontSize, bold: para.bold, color: para.color }];
  let y = cursorY;
  wrapPptxRuns(runs, availW, para.fontSize).forEach((entry, idx) => {
    const lineH = (entry.maxFont || para.fontSize) * 1.35;
    let startX = textLeft;
    if (!noWrap && para.align === "center") startX += Math.max(0, (availW - entry.width) / 2);
    else if (!noWrap && para.align === "right") startX += Math.max(0, availW - entry.width);
    out.push({
      x: startX,
      y,
      width: entry.width,
      height: lineH,
      runs: entry.runs,
      text: entry.runs.map((r) => r.text).join(""),
      ...(idx === 0 && para.listMarker ? { listMarker: para.listMarker, markerX } : {}),
      ...(entry.softWrap ? { softWrap: true } : {}),
      ...(entry.droppedSpaceBefore ? { droppedSpaceBefore: true } : {}),
    });
    y += lineH;
  });
  return y;
}

/** Lays out all paragraphs inside a PPTX text box with word wrap, `wrap="none"`, alignment, bullets, insets & vertical anchor (#669, #965, #972). */
export function layoutPptxTextBoxLines(box: PptxTextBox): PptxLaidOutLine[] {
  const ins = box.insets ?? { left: 7.2, top: 3.6, right: 7.2, bottom: 3.6 };
  const innerX = box.x + ins.left;
  const innerW = Math.max(24, box.width - ins.left - ins.right);
  const innerH = Math.max(12, box.height - ins.top - ins.bottom);
  const out: PptxLaidOutLine[] = [];
  let cursorY = box.y + ins.top;
  for (const para of box.paragraphs) {
    cursorY = pushParagraphLines(para, innerX, innerW, cursorY, out, Boolean(box.noWrap));
  }
  const contentH = cursorY - (box.y + ins.top);
  if (out.length > 0 && contentH < innerH) {
    const shift =
      box.anchor === "ctr" ? (innerH - contentH) / 2 : box.anchor === "b" ? innerH - contentH : 0;
    if (shift > 0) for (const line of out) line.y += shift;
  }
  return out;
}

function scaleAxisSizes(raw: number[] | undefined, count: number, total: number): number[] {
  if (raw && raw.length >= count) {
    const slice = raw.slice(0, count).map((v) => Math.max(0, v));
    const sum = slice.reduce((a, b) => a + b, 0);
    if (sum > 0) return slice.map((v) => (v / sum) * total);
  }
  const even = total / Math.max(1, count);
  return Array.from({ length: Math.max(1, count) }, () => even);
}

/** Computes exact column X/width and row Y/height coordinates respecting `a:gridCol` and `a:tr/@h`. */
export function resolvePptxTableGeometry(table: PptxTable): {
  colXs: number[];
  colWs: number[];
  rowYs: number[];
  rowHs: number[];
} {
  const rowCount = Math.max(1, table.rows.length);
  const colCount = Math.max(1, ...table.rows.map((r) => r.length), table.colWidths?.length ?? 0);
  const colWs = scaleAxisSizes(table.colWidths, colCount, table.width);
  const rowHs = scaleAxisSizes(table.rowHeights, rowCount, table.height);
  const colXs: number[] = [];
  let cx = table.x;
  for (const w of colWs) {
    colXs.push(cx);
    cx += w;
  }
  const rowYs: number[] = [];
  let ry = table.y;
  for (const h of rowHs) {
    rowYs.push(ry);
    ry += h;
  }
  return { colXs, colWs, rowYs, rowHs };
}

/** Wraps plain text for a PPTX table cell without horizontal squashing. */
export function wrapPptxCellText(
  text: string,
  maxWidth: number,
  fontSize: number,
  bold: boolean,
): string[] {
  const wrapped = wrapPptxRuns([{ text, fontSize, bold, color: "#0f172a" }], maxWidth, fontSize);
  return wrapped.map((entry) => entry.runs.map((r) => r.text).join(""));
}
