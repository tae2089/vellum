import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { parsePptxTabStops } from "../pptx-text-layout.js";
import type { PptxLevelStyle } from "../pptx-text-styles.js";
import type { PptxParagraph } from "../pptx-types.js";

/** A parsed paragraph with the layout values only the text layout reads. */
export type PptxFlowParagraph = PptxParagraph & { marginRight?: number };

function parseSpacingValue(
  pPrBody: string,
  tag: string,
  refFontSize: number,
): { pts?: number; pct?: number } {
  const blk = matchTagBlocks(pPrBody, tag)[0];
  if (!blk) return {};
  const ptsBlk = matchTagBlocks(blk.body, "a:spcPts")[0];
  if (ptsBlk) {
    const val = Number.parseInt(getXmlAttr(ptsBlk.header, "val") ?? "", 10);
    if (Number.isFinite(val)) return { pts: val / 100 };
  }
  const pctBlk = matchTagBlocks(blk.body, "a:spcPct")[0];
  if (pctBlk) {
    const val = Number.parseInt(getXmlAttr(pctBlk.header, "val") ?? "", 10);
    if (Number.isFinite(val)) return { pct: val / 100000, pts: (val / 100000) * refFontSize };
  }
  return {};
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
  const lnSpc = pPr ? parseSpacingValue(pPr.body, "a:lnSpc", refFontSize) : {};
  const spcBef = pPr ? parseSpacingValue(pPr.body, "a:spcBef", refFontSize) : {};
  const spcAft = pPr ? parseSpacingValue(pPr.body, "a:spcAft", refFontSize) : {};
  const marginRight = parseIntAttrOrUndefined(pPr?.header, "marR") ?? inherited.marginRight ?? 0;
  return {
    align: parseParaAlign(pPr, inherited.align),
    marginLeft: parseIntAttrOrUndefined(pPr?.header, "marL") ?? inherited.marginLeft ?? lvl * 18,
    indent: parseIntAttrOrUndefined(pPr?.header, "indent") ?? inherited.indent,
    spacing: {
      ...(marginRight > 0 ? { marginRight } : {}),
      ...(lnSpc.pct !== undefined ? { lineSpacingPct: lnSpc.pct } : {}),
      ...(lnSpc.pct === undefined && lnSpc.pts !== undefined ? { lineSpacingPts: lnSpc.pts } : {}),
      ...(spcBef.pts !== undefined ? { spaceBefore: spcBef.pts } : {}),
      ...(spcAft.pts !== undefined ? { spaceAfter: spcAft.pts } : {}),
      ...resolveTabProps(pPr, inherited),
    },
  };
}
