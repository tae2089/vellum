import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { emuToPt } from "./pptx-helpers.js";
import {
  type PptxThemeColors,
  parseBlipFillImagePath,
  parseGradientFill,
  resolveDrawingColor,
} from "./pptx-theme.js";
import type { PptxConnector, PptxGradientFill } from "./pptx-types.js";

export function stripPptxAlternateContent(xml: string): string {
  return xml.replace(
    /<mc:AlternateContent\b[^>]*>([\s\S]*?)<\/mc:AlternateContent>/g,
    (_full, inner: string) => {
      const choice = /<mc:Choice\b[^>]*>([\s\S]*?)<\/mc:Choice>/.exec(inner)?.[1];
      const fallback = /<mc:Fallback\b[^>]*>([\s\S]*?)<\/mc:Fallback>/.exec(inner)?.[1];
      // Prefer Fallback picture when Choice holds an unsupported OLE/SmartArt graphic (#1475).
      if (
        choice &&
        fallback &&
        /<(?:p:oleObj|dgm:relIds)\b/i.test(choice) &&
        /<(?:p:pic|a:blip)\b/i.test(fallback)
      ) {
        return fallback;
      }
      return choice ?? fallback ?? "";
    },
  );
}

function parseDashStyle(lnBody: string | undefined): string | undefined {
  if (!lnBody) return undefined;
  const dash = matchTagBlocks(lnBody, "a:prstDash")[0];
  const val = dash ? getXmlAttr(dash.header, "val") : null;
  return val && val !== "solid" ? val : undefined;
}

export function extractSolidFillColor(xml: string, theme: PptxThemeColors): string | undefined {
  if (matchTagBlocks(xml, "a:noFill").length > 0) return undefined;
  const solid = matchTagBlocks(xml, "a:solidFill")[0];
  return solid ? (resolveDrawingColor(solid.body, theme) ?? undefined) : undefined;
}

export interface PptxTransformMeta {
  rot?: number;
  flipH?: boolean;
  flipV?: boolean;
}

/** Extracts rotation (1/60000 deg) and flipH/flipV flags from `<a:xfrm>` / `<p:xfrm>`. (#668) */
export function parseTransformMeta(xml: string): PptxTransformMeta {
  const xfrm = matchTagBlocks(xml, "a:xfrm")[0] ?? matchTagBlocks(xml, "p:xfrm")[0];
  if (!xfrm) return {};
  const rotRaw = getXmlAttr(xfrm.header, "rot");
  const rotNum = rotRaw !== null ? Number.parseInt(rotRaw, 10) : Number.NaN;
  const rot = Number.isFinite(rotNum) && rotNum !== 0 ? rotNum / 60000 : undefined;
  const flipH =
    getXmlAttr(xfrm.header, "flipH") === "1" || getXmlAttr(xfrm.header, "flipH") === "true";
  const flipV =
    getXmlAttr(xfrm.header, "flipV") === "1" || getXmlAttr(xfrm.header, "flipV") === "true";
  return {
    ...(rot !== undefined ? { rot } : {}),
    ...(flipH ? { flipH: true } : {}),
    ...(flipV ? { flipV: true } : {}),
  };
}

export interface PptxStyleRefs {
  fillColor?: string;
  strokeColor?: string;
  fontColor?: string;
}

/** Resolves `<p:style>` `a:fillRef`, `a:lnRef`, and `a:fontRef` theme colors when `idx > 0`. (#668) */
export function parsePStyleRefs(spXml: string, theme: PptxThemeColors): PptxStyleRefs {
  const styleBlock = matchTagBlocks(spXml, "p:style")[0];
  if (!styleBlock) return {};
  const resolveRef = (tag: string, requirePositiveIdx: boolean): string | undefined => {
    const ref = matchTagBlocks(styleBlock.body, tag)[0];
    if (!ref) return undefined;
    if (requirePositiveIdx) {
      const idx = Number.parseInt(getXmlAttr(ref.header, "idx") ?? "0", 10);
      if (!Number.isFinite(idx) || idx <= 0) return undefined;
    }
    return resolveDrawingColor(ref.body, theme) ?? undefined;
  };
  const fillColor = resolveRef("a:fillRef", true);
  const strokeColor = resolveRef("a:lnRef", true);
  const fontColor = resolveRef("a:fontRef", false);
  return {
    ...(fillColor ? { fillColor } : {}),
    ...(strokeColor ? { strokeColor } : {}),
    ...(fontColor ? { fontColor } : {}),
  };
}

/** Parses a PPTX `<p:cxnSp>` connector with stroke color, width, rotation, flips, and arrow ends. (#668) */
export function parsePptxConnector(
  cxnXml: string,
  box: { x: number; y: number; width: number; height: number },
  theme: PptxThemeColors,
): PptxConnector {
  const spPr = matchTagBlocks(cxnXml, "p:spPr")[0]?.body ?? "";
  const ln = matchTagBlocks(spPr, "a:ln")[0];
  const refs = parsePStyleRefs(cxnXml, theme);
  const lnSolid = ln ? matchTagBlocks(ln.body, "a:solidFill")[0] : undefined;
  const strokeColor =
    (lnSolid ? resolveDrawingColor(lnSolid.body, theme) : null) ??
    refs.strokeColor ??
    theme.get("accent1") ??
    "#1e293b";
  const lnW = ln ? emuToPt(getXmlAttr(ln.header, "w"), 0) : 0;
  const strokeWidth = lnW > 0 ? Math.max(0.75, lnW) : 1.5;
  const headEndTag = ln ? matchTagBlocks(ln.body, "a:headEnd")[0] : undefined;
  const tailEndTag = ln ? matchTagBlocks(ln.body, "a:tailEnd")[0] : undefined;
  const headEnd = headEndTag ? (getXmlAttr(headEndTag.header, "type") ?? undefined) : undefined;
  const tailEnd = tailEndTag ? (getXmlAttr(tailEndTag.header, "type") ?? undefined) : undefined;
  const dashStyle = parseDashStyle(ln?.body);
  const meta = parseTransformMeta(spPr);
  return {
    ...box,
    strokeColor,
    strokeWidth,
    ...(dashStyle ? { dashStyle } : {}),
    ...meta,
    ...(headEnd && headEnd !== "none" ? { headEnd } : {}),
    ...(tailEnd && tailEnd !== "none" ? { tailEnd } : {}),
  };
}

/** Returns true when a PPTX shape/group/picture declares `<p:cNvPr hidden="1"/>` (#974). */
export function isPptxNodeHidden(body: string): boolean {
  const cNvPr = /<p:cNvPr\b([^>]*)>/i.exec(body)?.[1];
  const hidden = cNvPr ? getXmlAttr(cNvPr, "hidden")?.toLowerCase() : null;
  return hidden === "1" || hidden === "true";
}

function resolveShapeFillProps(
  spPrBody: string,
  hasExplicitNoFill: boolean,
  theme: PptxThemeColors,
  rels: ReadonlyMap<string, string> | undefined,
  styleFillColor: string | undefined,
) {
  const fillGradient = hasExplicitNoFill ? null : parseGradientFill(spPrBody, theme);
  const fillImagePath = hasExplicitNoFill ? undefined : parseBlipFillImagePath(spPrBody, rels);
  const fillColor =
    extractSolidFillColor(spPrBody, theme) ??
    fillGradient?.stops[0]?.color ??
    (hasExplicitNoFill || fillImagePath ? undefined : styleFillColor);
  return {
    ...(fillColor ? { fillColor } : {}),
    ...(fillGradient ? { fillGradient } : {}),
    ...(fillImagePath ? { fillImagePath } : {}),
  };
}

/** Resolves fill, gradient, picture fill, stroke, dash style, preset geometry, and font color reference. */
export function parseShapeFillStroke(
  spXml: string,
  theme: PptxThemeColors,
  rels?: ReadonlyMap<string, string>,
): {
  fillColor?: string;
  fillGradient?: PptxGradientFill;
  fillImagePath?: string;
  strokeColor?: string;
  strokeWidth?: number;
  dashStyle?: string;
  shapeType?: string;
  fontRefColor?: string;
} {
  const spPr = matchTagBlocks(spXml, "p:spPr")[0]?.body ?? "";
  const prstBlock = matchTagBlocks(spPr, "a:prstGeom")[0];
  const shapeType = prstBlock ? (getXmlAttr(prstBlock.header, "prst") ?? undefined) : undefined;
  const ln = matchTagBlocks(spPr, "a:ln")[0];
  const spPrBody = ln ? `${spPr.slice(0, ln.start)}${spPr.slice(ln.end)}` : spPr;
  const hasExplicitNoFill = matchTagBlocks(spPrBody, "a:noFill").length > 0;
  const hasExplicitLnNoFill = ln ? matchTagBlocks(ln.body, "a:noFill").length > 0 : false;
  const styleRefs = parsePStyleRefs(spXml, theme);
  const strokeColor =
    (ln ? extractSolidFillColor(ln.body, theme) : undefined) ??
    (hasExplicitLnNoFill ? undefined : styleRefs.strokeColor);
  const lnW = ln ? emuToPt(getXmlAttr(ln.header, "w"), 0) : 0;
  const dashStyle = parseDashStyle(ln?.body);
  return {
    ...resolveShapeFillProps(spPrBody, hasExplicitNoFill, theme, rels, styleRefs.fillColor),
    ...(strokeColor ? { strokeColor, strokeWidth: lnW > 0 ? Math.max(0.5, lnW) : 1 } : {}),
    ...(dashStyle ? { dashStyle } : {}),
    ...(shapeType ? { shapeType } : {}),
    ...(styleRefs.fontColor ? { fontRefColor: styleRefs.fontColor } : {}),
  };
}
