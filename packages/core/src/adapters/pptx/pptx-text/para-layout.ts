import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { parsePptxTabStops } from "../pptx-text-layout.js";
import type { PptxLevelStyle } from "../pptx-text-styles.js";
import type { PptxParagraph } from "../pptx-types.js";

/** A parsed paragraph with the layout values only the text layout reads. */
export type PptxFlowParagraph = PptxParagraph & { marginRight?: number; fontAlign?: string };

/** A spacing as written: points, or a fraction of the font size or line. */
export interface PptxSpacing {
  pts?: number;
  pct?: number;
}

export interface PptxParaSpacing {
  lineSpacing?: PptxSpacing;
  spaceBefore?: PptxSpacing;
  spaceAfter?: PptxSpacing;
}

function parseSpacingValue(body: string, tag: string): PptxSpacing | undefined {
  const blk = matchTagBlocks(body, tag)[0];
  if (!blk) return undefined;
  const read = (name: string, scale: number) => {
    const child = matchTagBlocks(blk.body, name)[0];
    const raw = (child && getXmlAttr(child.header, "val")) ?? "";
    // Strict OOXML writes percentages as "150%" rather than 150000 (#2695).
    const val = Number.parseFloat(raw);
    if (!Number.isFinite(val)) return undefined;
    return raw.trim().endsWith("%") ? val / 100 : val / scale;
  };
  const pts = read("a:spcPts", 100);
  if (pts !== undefined) return { pts };
  const pct = read("a:spcPct", 100000);
  return pct === undefined ? undefined : { pct };
}

/** Reads the spacing of a paragraph or list level; absent kinds stay inherited. */
export function parseParaSpacing(body: string): PptxParaSpacing {
  const lineSpacing = parseSpacingValue(body, "a:lnSpc");
  const spaceBefore = parseSpacingValue(body, "a:spcBef");
  const spaceAfter = parseSpacingValue(body, "a:spcAft");
  return {
    ...(lineSpacing ? { lineSpacing } : {}),
    ...(spaceBefore ? { spaceBefore } : {}),
    ...(spaceAfter ? { spaceAfter } : {}),
  };
}

function resolveSpacingProps(spacing: PptxParaSpacing, refFontSize: number) {
  const { lineSpacing: line, spaceBefore, spaceAfter } = spacing;
  const points = (value: PptxSpacing | undefined) =>
    value?.pts ?? (value?.pct === undefined ? undefined : value.pct * refFontSize);
  const before = points(spaceBefore);
  const after = points(spaceAfter);
  return {
    ...(line?.pct !== undefined ? { lineSpacingPct: line.pct } : {}),
    ...(line?.pts !== undefined ? { lineSpacingPts: line.pts } : {}),
    ...(before !== undefined ? { spaceBefore: before } : {}),
    ...(after !== undefined ? { spaceAfter: after } : {}),
  };
}

function parseParaAlign(
  pPr: { header: string } | undefined,
  fallback: PptxParagraph["align"] | undefined,
): PptxParagraph["align"] {
  const algn = pPr ? getXmlAttr(pPr.header, "algn") : null;
  if (algn === "dist") return "distributed";
  if (algn === "ctr") return "center";
  if (algn === "r") return "right";
  if (algn === "just" || algn === "justLow") return "justify";
  if (algn === "l") return "left";
  return fallback ?? "left";
}

function parseIntAttrOrUndefined(header: string | undefined, attr: string): number | undefined {
  if (!header) return undefined;
  const n = Number.parseInt(getXmlAttr(header, attr) ?? "", 10);
  return Number.isFinite(n) ? n / 12700 : undefined;
}

function resolveFontAlign(pPr: { header: string } | undefined, inherited: PptxLevelStyle) {
  const fontAlign = (pPr && getXmlAttr(pPr.header, "fontAlgn")) ?? inherited.fontAlign;
  return fontAlign ? { fontAlign } : {};
}

function resolveTabProps(
  pPr: { header: string; body: string } | undefined,
  inherited: PptxLevelStyle,
) {
  const tabStops = (pPr ? parsePptxTabStops(pPr.body) : undefined) ?? inherited.tabStops;
  const defTabSz = parseIntAttrOrUndefined(pPr?.header, "defTabSz") ?? inherited.defTabSz;
  return {
    ...(tabStops ? { tabStops } : {}),
    ...(defTabSz !== undefined && defTabSz > 0 ? { defTabSz } : {}),
  };
}

export function resolveParaLayoutProps(
  pPr: { header: string; body: string } | undefined,
  lvl: number,
  inherited: PptxLevelStyle,
  refFontSize: number,
) {
  const marginRight = parseIntAttrOrUndefined(pPr?.header, "marR") ?? inherited.marginRight ?? 0;
  return {
    align: parseParaAlign(pPr, inherited.align),
    marginLeft: parseIntAttrOrUndefined(pPr?.header, "marL") ?? inherited.marginLeft ?? lvl * 18,
    indent: parseIntAttrOrUndefined(pPr?.header, "indent") ?? inherited.indent,
    spacing: {
      ...resolveFontAlign(pPr, inherited),
      ...(marginRight > 0 ? { marginRight } : {}),
      ...resolveSpacingProps({ ...inherited, ...parseParaSpacing(pPr?.body ?? "") }, refFontSize),
      ...resolveTabProps(pPr, inherited),
    },
  };
}
