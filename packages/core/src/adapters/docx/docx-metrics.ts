import { distributeLine } from "./docx-distribute.js";
import { canvasBidiOverride } from "./docx-para/bidi-override.js";
import { eastAsianBoxWidth, isAtomicDocxRun } from "./docx-para/east-asian-layout.js";
import { smallCapsSpans } from "./docx-para/small-caps.js";
import { buildTabLeader } from "./docx-para/tab-leader.js";
import type { DocxAlign, DocxParagraph, DocxRun, DocxRunStyle, DocxTabStop } from "./docx-types.js";
import type { PositionedRun } from "./docx-wrap.js";

/** Narrow/average/wide proportional width table relative to font size (fallback when Canvas is unavailable). */
const ASCII_WIDTH_FACTORS = new Map<string, number>([
  [" ", 0.28],
  ["!", 0.28],
  ['"', 0.36],
  ["#", 0.56],
  ["$", 0.56],
  ["%", 0.89],
  ["&", 0.67],
  ["'", 0.2],
  ["(", 0.33],
  [")", 0.33],
  ["*", 0.39],
  ["+", 0.58],
  [",", 0.28],
  ["-", 0.33],
  [".", 0.28],
  ["/", 0.28],
  [":", 0.28],
  [";", 0.28],
  ["<", 0.58],
  ["=", 0.58],
  [">", 0.58],
  ["?", 0.56],
  ["@", 1.0],
  ["[", 0.28],
  ["\\", 0.28],
  ["]", 0.28],
  ["^", 0.47],
  ["_", 0.56],
  ["`", 0.33],
  ["{", 0.33],
  ["|", 0.26],
  ["}", 0.33],
  ["~", 0.58],
  ["A", 0.67],
  ["B", 0.67],
  ["C", 0.72],
  ["D", 0.72],
  ["E", 0.67],
  ["F", 0.61],
  ["G", 0.78],
  ["H", 0.72],
  ["I", 0.28],
  ["J", 0.5],
  ["K", 0.67],
  ["L", 0.56],
  ["M", 0.83],
  ["N", 0.72],
  ["O", 0.78],
  ["P", 0.67],
  ["Q", 0.78],
  ["R", 0.72],
  ["S", 0.67],
  ["T", 0.61],
  ["U", 0.72],
  ["V", 0.67],
  ["W", 0.94],
  ["X", 0.67],
  ["Y", 0.67],
  ["Z", 0.61],
  ["a", 0.56],
  ["b", 0.56],
  ["c", 0.5],
  ["d", 0.56],
  ["e", 0.56],
  ["f", 0.28],
  ["g", 0.56],
  ["h", 0.56],
  ["i", 0.22],
  ["j", 0.22],
  ["k", 0.5],
  ["l", 0.22],
  ["m", 0.83],
  ["n", 0.56],
  ["o", 0.56],
  ["p", 0.56],
  ["q", 0.56],
  ["r", 0.33],
  ["s", 0.5],
  ["t", 0.28],
  ["u", 0.56],
  ["v", 0.5],
  ["w", 0.72],
  ["x", 0.5],
  ["y", 0.5],
  ["z", 0.5],
]);

export function isCjkCodePoint(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x3000 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

/** Returns rendered text applying `w:caps` / `w:smallCaps` (#673). */
export function getRunDisplayText(text: string, style: DocxRunStyle): string {
  return style.caps || style.smallCaps ? text.toUpperCase() : text;
}

/** Returns effective font size accounting for superscript/subscript and smallCaps (#673). */
export function getEffectiveFontSize(style: DocxRunStyle): number {
  if (style.vertAlign === "superscript" || style.vertAlign === "subscript") {
    return Math.max(5, style.fontSize * 0.65);
  }
  if (style.smallCaps) {
    return Math.max(6, style.fontSize * 0.82);
  }
  return style.fontSize;
}

/** Vertical top-origin Canvas offset for superscript/subscript (#673). */
export function getVertAlignCanvasOffset(style: DocxRunStyle): number {
  if (style.vertAlign === "superscript") return -style.fontSize * 0.15;
  if (style.vertAlign === "subscript") return style.fontSize * 0.42;
  return 0;
}

/** Vertical PDF baseline offset for superscript/subscript (#673). */
export function getVertAlignPdfOffset(style: DocxRunStyle): number {
  if (style.vertAlign === "superscript") return style.fontSize * 0.35;
  if (style.vertAlign === "subscript") return -style.fontSize * 0.18;
  return 0;
}

let cachedMeasureCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null | false =
  null;

export function getMeasureContext():
  | CanvasRenderingContext2D
  | OffscreenCanvasRenderingContext2D
  | null {
  if (cachedMeasureCtx !== null) return cachedMeasureCtx || null;
  try {
    if (typeof OffscreenCanvas !== "undefined") {
      cachedMeasureCtx = new OffscreenCanvas(1, 1).getContext("2d") ?? false;
      return cachedMeasureCtx || null;
    }
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
      cachedMeasureCtx = document.createElement("canvas").getContext("2d") ?? false;
      return cachedMeasureCtx || null;
    }
  } catch {
    // Fall through to proportional width table.
  }
  cachedMeasureCtx = false;
  return null;
}

function measureWithCanvas(display: string, style: DocxRunStyle, effSize: number): number | null {
  if (display.includes("\t")) return null;
  const ctx = getMeasureContext();
  if (!ctx) return null;
  try {
    const weight = style.bold ? "700" : "400";
    const slant = style.italic ? "italic" : "normal";
    const fam = style.fontFamily || "sans-serif";
    ctx.font = `${slant} ${weight} ${effSize}px "${fam}", sans-serif`;
    const measured = ctx.measureText(canvasBidiOverride(display, style.directionOverride)).width;
    return Number.isFinite(measured) && measured > 0 ? measured : null;
  } catch {
    return null;
  }
}

function estimateFallbackCharWidth(ch: string, effSize: number): number {
  if (isCjkCodePoint(ch.codePointAt(0) ?? 32)) return effSize * 0.96;
  return effSize * (ASCII_WIDTH_FACTORS.get(ch) ?? 0.56);
}

/** Measures rendered run text width using Canvas when available, or proportional ASCII/CJK metrics (#674, #1583). */
export function estimateTextWidth(text: string, style: DocxRunStyle): number {
  const clean = text.replaceAll("\n", "");
  if (!clean) return 0;
  if (isAtomicDocxRun(style)) return eastAsianBoxWidth(clean, style, estimateTextWidth);
  if (!style.smallCaps) return measureOrdinaryText(clean, style);
  return smallCapsSpans(clean, style).reduce(
    (sum, span) => sum + measureOrdinaryText(span.text, span.style),
    0,
  );
}

function measureOrdinaryText(text: string, style: DocxRunStyle): number {
  const display = getRunDisplayText(text, style);
  const effSize = getEffectiveFontSize(style);
  const scale = style.charScalePct && style.charScalePct > 0 ? style.charScalePct / 100 : 1;
  const spacingExtra = style.charSpacingPt ? display.length * style.charSpacingPt : 0;
  const canvasWidth = measureWithCanvas(display, style, effSize);
  if (canvasWidth !== null) return Math.max(0, canvasWidth * scale + spacingExtra);

  let width = 0;
  for (const ch of display) {
    width += ch === "\t" ? effSize * 1.6 : estimateFallbackCharWidth(ch, effSize);
  }
  const base = style.bold ? width * 1.05 : width;
  return Math.max(0, base * scale + spacingExtra);
}

function measureSegmentUntilTab(runs: DocxRun[], startIdx: number): number {
  let width = 0;
  for (let i = startIdx; i < runs.length; i++) {
    const r = runs[i];
    if (!r) continue;
    const tabPos = r.text.indexOf("\t");
    if (tabPos >= 0) {
      width += estimateTextWidth(r.text.slice(0, tabPos), r.style);
      break;
    }
    width += estimateTextWidth(r.text, r.style);
  }
  return width;
}

function measureDecimalPrefixWidth(runs: DocxRun[]): number {
  let width = 0;
  for (const r of runs) {
    const beforeTab = r.text.split("\t")[0] ?? "";
    const dotPos = beforeTab.indexOf(".");
    if (dotPos >= 0) {
      width += estimateTextWidth(beforeTab.slice(0, dotPos), r.style);
      break;
    }
    width += estimateTextWidth(beforeTab, r.style);
    if (r.text.includes("\t")) break;
  }
  return width;
}

function measureSegmentForAlign(runs: DocxRun[], align: DocxTabStop["align"]): number {
  if (align === "left") return 0;
  if (align === "decimal") return measureDecimalPrefixWidth(runs);
  const segW = measureSegmentUntilTab(runs, 0);
  return align === "center" ? segW / 2 : segW;
}

function pushTabFragment(out: PositionedRun[], text: string, x: number, run: DocxRun): number {
  if (!text) return 0;
  const w = estimateTextWidth(text, run.style);
  out.push({
    text,
    x,
    width: w,
    style: run.style,
    ...(run.hyperlink ? { hyperlink: run.hyperlink } : {}),
    ...(run.tooltip ? { tooltip: run.tooltip } : {}),
    ...(run.footnoteRefId ? { footnoteRefId: run.footnoteRefId } : {}),
    ...(run.endnoteRefId ? { endnoteRefId: run.endnoteRefId } : {}),
  });
  return w;
}

function advanceToTabStop(
  out: PositionedRun[],
  cursorX: number,
  lineStartOffset: number,
  tabs: DocxTabStop[],
  run: DocxRun,
  remainingRuns: DocxRun[],
): number {
  const stop = tabs.find((t) => t.posPt > lineStartOffset + cursorX + 0.5);
  if (!stop) return cursorX + run.style.fontSize * 1.6;
  const alignShift = measureSegmentForAlign(remainingRuns, stop.align);
  const targetRelX = Math.max(cursorX + 4, stop.posPt - lineStartOffset - alignShift);
  const leader = buildTabLeader(
    stop.leader,
    cursorX,
    targetRelX - cursorX,
    run.style,
    estimateTextWidth,
  );
  if (leader) out.push(leader);
  return targetRelX;
}

/** Positions a single-line paragraph containing `\t` according to explicit `w:tabs` stops (#688). */
export function layoutTabbedParagraphLine(
  runs: DocxRun[],
  tabs: DocxTabStop[],
  lineStartOffset: number,
): { runs: PositionedRun[]; width: number; height: number } | null {
  if (!runs.some((r) => r.text.includes("\t")) || tabs.length === 0) return null;
  if (runs.some((r) => r.text.includes("\n"))) return null;
  const out: PositionedRun[] = [];
  let cursorX = 0;
  let maxFont = 11;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (!run) continue;
    maxFont = Math.max(maxFont, run.style.fontSize);
    const parts = run.text.split("\t");
    for (let p = 0; p < parts.length; p++) {
      cursorX += pushTabFragment(out, parts[p] ?? "", cursorX, run);
      if (p >= parts.length - 1) continue;
      const rest = parts.slice(p + 1).join("\t");
      const remaining: DocxRun[] = [
        ...(rest ? [{ ...run, text: rest }] : []),
        ...runs.slice(i + 1),
      ];
      cursorX = advanceToTabStop(out, cursorX, lineStartOffset, tabs, run, remaining);
    }
  }
  return { runs: out, width: cursorX, height: maxFont * 1.45 };
}

function countSpaces(runs: PositionedRun[]): number {
  let count = 0;
  for (const r of runs) {
    if (r.style.inline || isAtomicDocxRun(r.style)) continue;
    for (const ch of r.text) if (ch === " ") count += 1;
  }
  return count;
}

function splitRunForJustify(
  r: PositionedRun,
  stretch: { shift: number; remaining: number },
  perSpace: number,
  out: PositionedRun[],
): void {
  if (r.style.inline || isAtomicDocxRun(r.style) || !r.text.includes(" ")) {
    out.push({ ...r, x: r.x + stretch.shift });
    return;
  }
  const naturalSpace = estimateTextWidth(" ", r.style);
  let localX = r.x + stretch.shift;
  for (const [text] of r.text.matchAll(/ +|[^ ]+/g)) {
    const isSpace = text[0] === " ";
    const stretchedSpaces = isSpace ? Math.min(stretch.remaining, text.length) : 0;
    const extra = stretchedSpaces * perSpace;
    const width = isSpace ? naturalSpace * text.length + extra : estimateTextWidth(text, r.style);
    // Whitespace still contributes characters, paint, and link area after justification.
    out.push({ ...r, text, x: localX, width });
    localX += width;
    stretch.remaining -= stretchedSpaces;
    stretch.shift += extra;
  }
}

/** Distributes remaining width evenly across spaces for justified non-final lines (#673). */
export function justifyPositionedRuns(
  runs: PositionedRun[],
  lineWidth: number,
  availWidth: number,
  align: DocxAlign,
  isLastLine: boolean,
  trailingSpaces = 0,
): PositionedRun[] {
  const extra = availWidth - lineWidth;
  if (align === "distribute" && extra > 0.5) return distributeLine(runs, extra);
  if (align !== "justify" || isLastLine || extra <= 0.5) return runs;
  const spaceCount = countSpaces(runs) - trailingSpaces;
  if (spaceCount <= 0) return runs;
  const perSpace = extra / spaceCount;
  const out: PositionedRun[] = [];
  const stretch = { shift: 0, remaining: spaceCount };
  for (const r of runs) splitRunForJustify(r, stretch, perSpace, out);
  return out;
}

export function listMarkerWidth(para: DocxParagraph, minimumTabWidth = 16): number {
  if (!para.listMarker) return 0;
  const markerStyle = para.listMarkerStyle ??
    para.runs[0]?.style ?? {
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      fontSize: para.defaultFontSize ?? 11,
      color: "#111827",
      highlight: null,
      fontFamily: "sans-serif",
    };

  const pictureWidth = para.listMarkerImage?.widthPt;
  const text = (pictureWidth ? "" : para.listMarker) + (para.listSuffix === "nothing" ? "" : " ");
  const width = (pictureWidth ?? 0) + estimateTextWidth(text, markerStyle);
  return para.listSuffix === "nothing" || para.listSuffix === "space"
    ? width
    : Math.max(minimumTabWidth, width);
}
