import { graphemes } from "../../graphemes.js";
import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { formatOmmlToPlainText, parseOmmlMath } from "../office-charts-omml.js";
import { mathRunWidth } from "../office-math/run-box.js";
import { extractAllTagBodies, matchBalancedTags } from "../office-xml-balance.js";
import { findDirectXmlChildren, parsePptxRunFonts } from "./pptx-font-utils.js";
import type { RunPaint } from "./pptx-run-paint.js";
import { mathOf } from "./pptx-text/math-run.js";
import type { PptxLevelStyle } from "./pptx-text-styles.js";
import { type PptxThemeColors, resolveDrawingColor } from "./pptx-theme.js";
import type { PptxRun, PptxTabStop } from "./pptx-types.js";

/** OOXML default `defTabSz` when omitted on `<a:pPr>`: `914400` EMU = 1 inch = `72pt` (#1680). */
export const DEFAULT_PPTX_TAB_INTERVAL_PT = 72;

export type PptxTextMeasurer = (
  text: string,
  fontSize: number,
  bold: boolean,
  italic?: boolean,
  fontFamily?: string,
  eastAsiaFont?: string,
) => number;

export interface PptxPositionedRun {
  drawY?: number;
  drawAngle?: number;
  text: string;
  x: number;
  width: number;
  fontSize: number;
  bold: boolean;
  italic?: boolean;
  underline?: boolean;
  paint?: RunPaint;
  strike?: boolean;
  baseline?: number;
  highlightColor?: string;
  fontFamily?: string;
  eastAsiaFont?: string;
  csFont?: string;
  letterSpacingPt?: number;
  color: string;
  hyperlink?: string;
  destSlidePath?: string;
  destSlideIndex?: number;
}

/** Counts what reads as one character: letter spacing goes between these (#3454). */
export function countGraphemes(text: string): number {
  let count = 0;
  for (const _cluster of graphemes(text)) count += 1;
  return count;
}

/** Counts Unicode code points without splitting surrogate pairs. */
export function countCodePoints(text: string): number {
  let count = 0;
  for (const _ch of text) count += 1;
  return count;
}

/** Measures text using run font family and applies `letterSpacingPt` consistently with canvas rendering (#1671, #1677). */
export function measurePptxRunText(
  text: string,
  fontSize: number,
  run: Pick<PptxRun, "bold" | "italic" | "fontFamily" | "eastAsiaFont" | "letterSpacingPt">,
  measure: PptxTextMeasurer,
): number {
  if (!text) return 0;
  const math = mathOf(run);
  if (math)
    return mathRunWidth({ math, fontSize }, (part, style) =>
      measure(part, style.fontSize, run.bold, run.italic, run.fontFamily, run.eastAsiaFont),
    );
  const base = measure(text, fontSize, run.bold, run.italic, run.fontFamily, run.eastAsiaFont);
  const spacing = run.letterSpacingPt ?? 0;
  if (spacing === 0) return base;
  return Math.max(0, base + countGraphemes(text.replace(/[\n\t]/g, "")) * spacing);
}

/** Parses `<a:tabLst><a:tab pos="..." algn="..."/></a:tabLst>` from a paragraph properties XML fragment (#1680). */
export function parsePptxTabStops(pPrBody: string): PptxTabStop[] | undefined {
  if (!pPrBody?.includes("tabLst")) return undefined;
  const tabLst = findDirectXmlChildren(pPrBody).find((c) => c.tag === "a:tabLst");
  if (!tabLst) return undefined;
  const stops: PptxTabStop[] = [];
  for (const tab of matchTagBlocks(tabLst.body, "a:tab")) {
    const rawPos = Number.parseInt(getXmlAttr(tab.header, "pos") ?? "", 10);
    if (!Number.isFinite(rawPos) || rawPos < 0) continue;
    const rawAlign = getXmlAttr(tab.header, "algn")?.toLowerCase();
    const align: PptxTabStop["align"] =
      rawAlign === "ctr" || rawAlign === "r" || rawAlign === "dec" ? rawAlign : "l";
    stops.push({ posPt: rawPos / 12700, align });
  }
  return stops.length > 0 ? stops.sort((a, b) => a.posPt - b.posPt) : undefined;
}

function runEffectiveFontSize(run: PptxPositionedRun): number {
  return run.baseline !== undefined && run.baseline !== 0 ? run.fontSize * 0.65 : run.fontSize;
}

function splitRunsByTabChar(
  runs: PptxPositionedRun[],
  measure?: PptxTextMeasurer,
): PptxPositionedRun[][] {
  const segments: PptxPositionedRun[][] = [[]];
  for (const run of runs) {
    if (!run.text.includes("\t")) {
      segments.at(-1)?.push({ ...run });
      continue;
    }
    const parts = run.text.split("\t");
    const totalLen = Math.max(1, countCodePoints(run.text));
    const sz = runEffectiveFontSize(run);
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i] ?? "";
      if (part.length > 0) {
        const partW = measure
          ? measurePptxRunText(part, sz, run, measure)
          : run.width * (countCodePoints(part) / totalLen);
        segments.at(-1)?.push({ ...run, text: part, width: partW });
      }
      if (i < parts.length - 1) segments.push([]);
    }
  }
  return segments;
}

function resolveNextTabStop(
  relCursorX: number,
  tabStops: readonly PptxTabStop[] | undefined,
  defTabSzPt: number,
): { posPt: number; align: PptxTabStop["align"] } {
  const explicit = tabStops?.find((s) => s.posPt > relCursorX + 0.5);
  if (explicit) return explicit;
  const interval = defTabSzPt > 0 ? defTabSzPt : DEFAULT_PPTX_TAB_INTERVAL_PT;
  const nextPos = (Math.floor((relCursorX + 0.5) / interval) + 1) * interval;
  return { posPt: nextPos, align: "l" };
}

function findDecimalOffset(seg: readonly PptxPositionedRun[], segW: number): number {
  let acc = 0;
  for (const run of seg) {
    const dotIdx = run.text.indexOf(".");
    if (dotIdx >= 0) {
      const ratio = dotIdx / Math.max(1, countCodePoints(run.text));
      return acc + run.width * ratio;
    }
    acc += run.width;
  }
  return segW;
}

/**
 * Splits a laid-out line containing `\t` into tab-aligned segments using `<a:tabLst>` stops
 * (`l`, `ctr`, `r`, `dec`) or falling back to `defTabSz` (default `72pt`) (#1680).
 */
export function applyTabStopsToRuns(
  runs: PptxPositionedRun[],
  textLeftOffset: number,
  tabStops: readonly PptxTabStop[] | undefined,
  defTabSzPt: number,
  measure?: PptxTextMeasurer,
): { runs: PptxPositionedRun[]; width: number; text: string } | null {
  if (!runs.some((r) => r.text.includes("\t"))) return null;
  const segments = splitRunsByTabChar(runs, measure);
  const outRuns: PptxPositionedRun[] = [];
  let cursorX = 0;
  const segTexts: string[] = [];

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i] ?? [];
    const segW = seg.reduce((sum, r) => sum + r.width, 0);
    let segStartX = cursorX;
    if (i > 0) {
      const stop = resolveNextTabStop(textLeftOffset + cursorX, tabStops, defTabSzPt);
      const stopRelX = stop.posPt - textLeftOffset;
      if (stop.align === "r") segStartX = Math.max(cursorX, stopRelX - segW);
      else if (stop.align === "ctr") segStartX = Math.max(cursorX, stopRelX - segW / 2);
      else if (stop.align === "dec") {
        segStartX = Math.max(cursorX, stopRelX - findDecimalOffset(seg, segW));
      } else segStartX = Math.max(cursorX, stopRelX);
    }
    let rx = segStartX;
    for (const run of seg) {
      outRuns.push({ ...run, x: rx });
      rx += run.width;
    }
    cursorX = rx;
    segTexts.push(seg.map((r) => r.text).join(""));
  }
  return { runs: outRuns, width: cursorX, text: segTexts.join("\t") };
}

export interface PptxMathExtractResult {
  text: string;
  warning?: string;
  usedFallback?: boolean;
}

/** Extracts human-readable text from `<a14:m>` / `<m:oMathPara>` / `<m:oMath>` XML (#1679). */
export function extractPptxMathText(mathXml: string): { text: string; partial: boolean } {
  const oMaths = matchBalancedTags(mathXml, ["m:oMath"]);
  const sources = oMaths.length > 0 ? oMaths.map((m) => m.full) : [mathXml];
  const parts: string[] = [];
  let partial = false;
  for (const src of sources) {
    const nodes = parseOmmlMath(src);
    const formatted = formatOmmlToPlainText(nodes).trim();
    if (formatted) {
      if (formatted.includes("[unsupported math:")) partial = true;
      parts.push(formatted);
    } else {
      const raw = extractAllTagBodies(src, "m:t")
        .map((t) => decodeXmlEntities(t))
        .join("")
        .trim();
      if (raw) {
        parts.push(raw);
        partial = true;
      }
    }
  }
  return { text: parts.join(" "), partial };
}

function readFallbackPlainText(fallbackXml: string): string {
  const aText = matchTagBlocks(fallbackXml, "a:t")
    .map((t) => decodeXmlEntities(t.body))
    .join("");
  if (aText.trim()) return aText;
  return extractAllTagBodies(fallbackXml, "m:t")
    .map((t) => decodeXmlEntities(t))
    .join("");
}

/**
 * Resolves a `<mc:AlternateContent>` node inside `<a:p>`, extracting OMML math text from
 * `<a14:m>` or falling back to `<mc:Fallback>` text with a warning (#1679).
 */
export function resolveInlineMathAlternateContent(altBody: string): PptxMathExtractResult {
  const choiceBody = matchTagBlocks(altBody, "mc:Choice")[0]?.body ?? "";
  const fallbackBody = matchTagBlocks(altBody, "mc:Fallback")[0]?.body ?? "";
  if (choiceBody && !/<(?:a14:m|m:oMathPara|m:oMath)\b/i.test(choiceBody)) {
    return { text: readFallbackPlainText(choiceBody) };
  }
  const mathResult = extractPptxMathText(choiceBody);
  const fallbackText = fallbackBody ? readFallbackPlainText(fallbackBody) : "";
  if (mathResult.text && !mathResult.partial) {
    return { text: mathResult.text };
  }
  if (fallbackText.trim() && (!mathResult.text || mathResult.text.includes("[unsupported math:"))) {
    return {
      text: fallbackText,
      usedFallback: true,
      warning: "PPTX math equation (a14:m) could not be rendered; displaying fallback text.",
    };
  }
  if (mathResult.text) {
    return {
      text: mathResult.text,
      warning: "PPTX math equation (a14:m) contains partially unsupported syntax.",
    };
  }
  if (fallbackText.trim()) {
    return {
      text: fallbackText,
      usedFallback: true,
      warning: "PPTX math equation (a14:m) could not be rendered; displaying fallback text.",
    };
  }
  return {
    text: "",
    warning: "PPTX math equation (a14:m) could not be rendered and has no fallback text.",
  };
}

/** Reads ONLY direct-child fills of `<a:rPr>` so outline/shadow/glow/highlight colors never bleed into text color (#1574, #1672). */
export function resolveRunColorNoHighlight(
  body: string,
  theme: PptxThemeColors,
): { color: string | null; highlightColor?: string } {
  const direct = findDirectXmlChildren(body);
  const hlBlock = direct.find((c) => c.tag === "a:highlight");
  const highlightColor = hlBlock
    ? (resolveDrawingColor(hlBlock.body, theme) ?? undefined)
    : undefined;
  const solidFill = direct.find((c) => c.tag === "a:solidFill");
  const color = solidFill ? resolveDrawingColor(solidFill.body, theme) : null;
  return { color, ...(highlightColor ? { highlightColor } : {}) };
}

export function mergeRunFontsWithFallback(
  rPrBody: string,
  theme: PptxThemeColors,
  fallback: PptxLevelStyle,
) {
  const fonts = parsePptxRunFonts(rPrBody, theme);
  const fontFamily = fonts.fontFamily ?? fallback.fontFamily;
  const eastAsiaFont = fonts.eastAsiaFont ?? fallback.eastAsiaFont;
  const csFont = fonts.csFont ?? fallback.csFont;
  return {
    ...(fontFamily ? { fontFamily } : {}),
    ...(eastAsiaFont ? { eastAsiaFont } : {}),
    ...(csFont ? { csFont } : {}),
  };
}

/** Underline, strike, baseline, spacing and paint that a run takes from its list level. */
export function inheritedDecor(level: PptxLevelStyle, fontScale: number) {
  return {
    ...(level.underline ? { underline: true } : {}),
    ...(level.strike ? { strike: true } : {}),
    ...(level.baseline ? { baseline: level.baseline } : {}),
    ...(level.letterSpacingPt ? { letterSpacingPt: level.letterSpacingPt * fontScale } : {}),
    ...(level.paint ? { paint: level.paint } : {}),
  };
}

export function buildInheritedRunStyle(
  fallback: PptxLevelStyle,
  fontScale: number,
): Omit<PptxRun, "text"> {
  return {
    fontSize: (fallback.fontSize ?? 16) * fontScale,
    bold: Boolean(fallback.bold),
    ...(fallback.italic ? { italic: true } : {}),
    ...inheritedDecor(fallback, fontScale),
    ...(fallback.fontFamily ? { fontFamily: fallback.fontFamily } : {}),
    ...(fallback.eastAsiaFont ? { eastAsiaFont: fallback.eastAsiaFont } : {}),
    ...(fallback.csFont ? { csFont: fallback.csFont } : {}),
    color: fallback.color ?? "#0f172a",
  };
}
