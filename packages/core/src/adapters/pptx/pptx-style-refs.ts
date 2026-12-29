import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { resolveOfficeAlternates } from "../office-alternates.js";
import { parseCustomGeom } from "./pptx-custom-geom.js";
import { emuToPt } from "./pptx-helpers.js";
import { parseDashStyle } from "./pptx-shape/line-dash.js";
import { type PictureTile, parseBlipFillTile } from "./pptx-shape/picture-tile.js";
import { type PptxShadow, parseOuterShadow } from "./pptx-shape/shape-shadow.js";
import { parseStrokeGeometry, type StrokeGeometry } from "./pptx-shape/stroke-geometry.js";
import { type PptxStyleRefs, parsePStyleRefs } from "./pptx-shape/style-matrix-ref.js";
import {
  type PptxThemeColors,
  parseBlipFillImagePath,
  parseGradientFill,
  parsePatternFill,
  resolveDrawingColor,
} from "./pptx-theme.js";
import type {
  PptxConnector,
  PptxCustomGeom,
  PptxDashStyle,
  PptxGradientFill,
  PptxGradientFrame,
  PptxPatternFill,
} from "./pptx-types.js";

export { type PptxStyleRefs, parsePStyleRefs };

export interface GroupFillContext {
  fillColor?: string;
  fillGradient?: PptxGradientFill;
  fillPattern?: PptxPatternFill;
  fillImagePath?: string;
  fillImageTile?: PictureTile;
}

export function stripPptxAlternateContent(xml: string): string {
  return resolveOfficeAlternates(xml, "pptx", (choice, fallback) => {
    // Keep inline math AlternateContent intact so paragraph parser can extract a14:m or fall back with a warning (#1679).
    if (
      choice &&
      /<(?:a14:m|m:oMathPara|m:oMath)\b/i.test(choice) &&
      !/<(?:p:sp|p:pic|p:graphicFrame|p:grpSp|p:cxnSp)\b/i.test(choice)
    ) {
      return `<mc:AlternateContent><mc:Choice>${choice}</mc:Choice><mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`;
    }
    // Prefer Fallback picture when Choice holds an unsupported OLE/SmartArt graphic (#1475).
    if (
      choice &&
      fallback &&
      /<(?:p:oleObj|dgm:relIds)\b/i.test(choice) &&
      /<(?:p:pic|a:blip)\b/i.test(fallback)
    ) {
      return fallback;
    }
    return choice;
  });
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

function parseAdjustments(prstBody: string): Record<string, number> | undefined {
  const avLst = matchTagBlocks(prstBody, "a:avLst")[0];
  if (!avLst) return undefined;
  const out: Record<string, number> = {};
  let count = 0;
  for (const gd of matchTagBlocks(avLst.body, "a:gd")) {
    const name = getXmlAttr(gd.header, "name");
    const fmla = getXmlAttr(gd.header, "fmla");
    if (!name || !fmla) continue;
    const m = /^val\s+(-?\d+(?:\.\d+)?)$/.exec(fmla.trim());
    if (!m?.[1]) continue;
    out[name] = Number.parseFloat(m[1]) / 100000;
    count++;
  }
  return count > 0 ? out : undefined;
}

function markerDimension(raw: string | null) {
  return raw === "sm" || raw === "med" || raw === "lg" ? raw : undefined;
}

function readConnectorEnd(lnBody: string, side: "head" | "tail") {
  const header = matchTagBlocks(lnBody, `a:${side}End`)[0]?.header ?? "";
  const type = getXmlAttr(header, "type");
  if (!type || type === "none") return {};
  const width = markerDimension(getXmlAttr(header, "w"));
  const length = markerDimension(getXmlAttr(header, "len"));
  const size = width || length ? { width, length } : undefined;
  return side === "head"
    ? { headEnd: type, ...(size ? { headEndSize: size } : {}) }
    : { tailEnd: type, ...(size ? { tailEndSize: size } : {}) };
}

/** Tests the shape's own preset before treating it as a straight connector. */
export function isLineShape(xml: string): boolean {
  const props = matchTagBlocks(xml, "p:spPr")[0]?.body ?? "";
  const geom = matchTagBlocks(props, "a:prstGeom")[0];
  const preset = getXmlAttr(geom?.header ?? "", "prst");
  return preset === "line" || preset === "lineInv";
}

export function lineShapeHasStroke(xml: string): boolean {
  const props = matchTagBlocks(xml, "p:spPr")[0]?.body ?? "";
  const line = matchTagBlocks(props, "a:ln")[0]?.body ?? "";
  return matchTagBlocks(line, "a:noFill").length === 0;
}

/** Parses an open PPTX connector or line shape with geometry, transform, and arrow ends. */
export function parsePptxConnector(
  cxnXml: string,
  box: { x: number; y: number; width: number; height: number },
  theme: PptxThemeColors,
): PptxConnector {
  const spPr = matchTagBlocks(cxnXml, "p:spPr")[0]?.body ?? "";
  const prstBlock = matchTagBlocks(spPr, "a:prstGeom")[0];
  const connectorType = prstBlock ? (getXmlAttr(prstBlock.header, "prst") ?? undefined) : undefined;
  const adjustments = prstBlock ? parseAdjustments(prstBlock.body) : undefined;
  const ln = matchTagBlocks(spPr, "a:ln")[0];
  const refs = parsePStyleRefs(cxnXml, theme);
  const strokeGradient = ln ? parseGradientFill(ln.body, theme) : null;
  const strokeColor =
    (ln ? extractSolidFillColor(ln.body, theme) : undefined) ??
    strokeGradient?.stops[0]?.color ??
    refs.strokeColor ??
    theme.get("accent1") ??
    "#1e293b";
  const lnW = ln ? emuToPt(getXmlAttr(ln.header, "w"), 0) : 0;
  const dashStyle = parseDashStyle(ln?.body);
  return {
    ...box,
    strokeColor,
    strokeWidth: lnW > 0 ? Math.max(0.75, lnW) : 1.5,
    ...(strokeGradient ? { strokeGradient } : {}),
    ...(dashStyle ? { dashStyle } : {}),
    ...parseTransformMeta(spPr),
    ...readConnectorEnd(ln?.body ?? "", "head"),
    ...readConnectorEnd(ln?.body ?? "", "tail"),
    ...(connectorType ? { connectorType } : {}),
    ...(adjustments ? { adjustments } : {}),
  };
}

/** Returns true when a PPTX shape/group/picture declares `<p:cNvPr hidden="1"/>` (#974). */
export function isPptxNodeHidden(body: string): boolean {
  const cNvPr = /<p:cNvPr\b([^>]*)>/i.exec(body)?.[1];
  const hidden = cNvPr ? getXmlAttr(cNvPr, "hidden")?.toLowerCase() : null;
  return hidden === "1" || hidden === "true";
}

/** Parses normalized `<a:srcRect>` `[0..1]` crop/inset values (`1/100000` units) (#1026, #1475). */
export function parseSrcRect(
  body: string,
): { l: number; t: number; r: number; b: number } | undefined {
  const m = /<a:srcRect\b([^>]*?)\/?>/.exec(body);
  if (!m?.[1]) return undefined;
  const read = (attr: string) => {
    const raw = getXmlAttr(m[1] ?? "", attr);
    const n = raw !== null ? Number.parseInt(raw, 10) : 0;
    return Number.isFinite(n) ? n / 100000 : 0;
  };
  const l = read("l");
  const t = read("t");
  const r = read("r");
  const b = read("b");
  if (l + r >= 1 || t + b >= 1) return undefined;
  return l !== 0 || t !== 0 || r !== 0 || b !== 0 ? { l, t, r, b } : undefined;
}

/** Extracts `[0..1]` picture opacity from `<a:alphaModFix amt="..."/>` inside `<a:blip>` / `<a:blipFill>` (#1674). */
export function parseBlipOpacity(picBody: string): number | undefined {
  const blip = matchTagBlocks(picBody, "a:blip")[0];
  const blipFill = matchTagBlocks(picBody, "a:blipFill")[0];
  const alpha =
    (blip ? matchTagBlocks(blip.body, "a:alphaModFix")[0] : undefined) ??
    (blipFill ? matchTagBlocks(blipFill.body, "a:alphaModFix")[0] : undefined);
  const raw = alpha ? getXmlAttr(alpha.header, "amt") : null;
  const n = raw !== null ? Number.parseFloat(raw) : Number.NaN;
  if (!Number.isFinite(n)) return undefined;
  return Math.max(0, Math.min(1, n / 100000));
}

function resolveFillFromBody(
  spPrBody: string,
  hasExplicitNoFill: boolean,
  theme: PptxThemeColors,
  rels: ReadonlyMap<string, string> | undefined,
): GroupFillContext | null {
  if (hasExplicitNoFill) return null;
  const fillGradient = parseGradientFill(spPrBody, theme);
  const fillImagePath = parseBlipFillImagePath(spPrBody, rels);
  const fillImageTile = fillImagePath ? parseBlipFillTile(spPrBody) : undefined;
  const patt = parsePatternFill(spPrBody, theme);
  const solid = extractSolidFillColor(spPrBody, theme);
  const fillColor = solid ?? fillGradient?.stops[0]?.color ?? patt?.blendedColor;
  if (!fillColor && !fillGradient && !fillImagePath && !patt) return null;
  return {
    ...(fillColor ? { fillColor } : {}),
    ...(fillGradient ? { fillGradient } : {}),
    ...(patt ? { fillPattern: patt.pattern } : {}),
    ...(fillImagePath ? { fillImagePath } : {}),
    ...(fillImageTile ? { fillImageTile } : {}),
  };
}

/** Resolves effective inheritable group fill from `<p:grpSpPr>` (#1676). */
export function resolveGroupFill(
  grpSpPrBody: string,
  theme: PptxThemeColors,
  rels: ReadonlyMap<string, string> | undefined,
  parent: GroupFillContext | null,
  frame?: PptxGradientFrame,
): GroupFillContext | null {
  if (!grpSpPrBody) return parent;
  const ln = matchTagBlocks(grpSpPrBody, "a:ln")[0];
  const body = ln ? `${grpSpPrBody.slice(0, ln.start)}${grpSpPrBody.slice(ln.end)}` : grpSpPrBody;
  if (matchTagBlocks(body, "a:noFill").length > 0) return null;
  if (matchTagBlocks(body, "a:grpFill").length > 0) return parent;
  const own = resolveFillFromBody(body, false, theme, rels);
  if (own?.fillGradient && frame) own.fillGradient.frame = frame;
  return own ?? parent;
}

function resolveShapeFillProps(
  spPrBody: string,
  hasExplicitNoFill: boolean,
  theme: PptxThemeColors,
  rels: ReadonlyMap<string, string> | undefined,
  refs: PptxStyleRefs,
  groupFill: GroupFillContext | null | undefined,
): GroupFillContext {
  if (hasExplicitNoFill) return {};
  if (matchTagBlocks(spPrBody, "a:grpFill").length > 0 && groupFill) {
    return { ...groupFill };
  }
  const own = resolveFillFromBody(spPrBody, false, theme, rels);
  if (own) return own;
  const format = refs.fillFormat;
  if (format) {
    const noFill = matchTagBlocks(format.xml, "a:noFill").length > 0;
    const inherited = resolveFillFromBody(format.xml, noFill, format.theme, undefined);
    if (inherited || noFill) return inherited ?? {};
  }
  return refs.fillColor ? { fillColor: refs.fillColor } : {};
}

/** Resolves fill, gradient, pattern, group fill, custom geom, stroke, dash style, preset geometry, and font color reference. */
export function parseShapeFillStroke(
  spXml: string,
  theme: PptxThemeColors,
  rels?: ReadonlyMap<string, string>,
  groupFill?: GroupFillContext | null,
): GroupFillContext & {
  strokeGeometry?: StrokeGeometry;
  shadow?: PptxShadow;
  strokeColor?: string;
  strokeGradient?: PptxGradientFill;
  doubleStroke?: boolean;
  strokeWidth?: number;
  dashStyle?: PptxDashStyle;
  shapeType?: string;
  adjustments?: Partial<Record<"adj" | "adj1" | "adj2", number>>;
  customGeom?: PptxCustomGeom;
  fontRefColor?: string;
} {
  const spPr = matchTagBlocks(spXml, "p:spPr")[0]?.body ?? "";
  const prstBlock = matchTagBlocks(spPr, "a:prstGeom")[0];
  const customGeom = parseCustomGeom(spPr);
  const shapeType = customGeom
    ? "custom"
    : prstBlock
      ? (getXmlAttr(prstBlock.header, "prst") ?? undefined)
      : undefined;
  const ln = matchTagBlocks(spPr, "a:ln")[0];
  const spPrBody = ln ? `${spPr.slice(0, ln.start)}${spPr.slice(ln.end)}` : spPr;
  const hasExplicitNoFill = matchTagBlocks(spPrBody, "a:noFill").length > 0;
  const styleRefs = parsePStyleRefs(spXml, theme);
  const ownEffects =
    matchTagBlocks(spPr, "a:effectLst")[0] ?? matchTagBlocks(spPr, "a:effectDag")[0];
  const shadow = ownEffects ? parseOuterShadow(ownEffects.body, theme) : styleRefs.shadow;
  return {
    ...resolveShapeFillProps(spPrBody, hasExplicitNoFill, theme, rels, styleRefs, groupFill),
    ...resolveShapeStroke(ln, theme, styleRefs),
    ...(shadow ? { shadow } : {}),
    ...(shapeType ? { shapeType } : {}),
    ...presetAdjustments(prstBlock?.body),
    ...(customGeom ? { customGeom } : {}),
    ...(styleRefs.fontColor ? { fontRefColor: styleRefs.fontColor } : {}),
  };
}

export function presetAdjustments(xml?: string) {
  const list = xml && matchTagBlocks(xml, "a:avLst")[0];
  if (!list) return {};
  const adjustments: Partial<Record<"adj" | "adj1" | "adj2", number>> = {};
  for (const guide of matchTagBlocks(list.body, "a:gd")) {
    const name = getXmlAttr(guide.header, "name");
    if (name !== "adj" && name !== "adj1" && name !== "adj2") continue;
    const formula = getXmlAttr(guide.header, "fmla")?.trim();
    const value = formula && /^val\s+(-?\d+)$/.exec(formula);
    if (value && Number.isFinite(Number(value[1])))
      adjustments[name] = Math.max(0, Number(value[1]) / 100000);
  }
  return Object.keys(adjustments).length ? { adjustments } : {};
}

type Outline = ReturnType<typeof matchTagBlocks>[number];

function resolveShapeStroke(ln: Outline | undefined, theme: PptxThemeColors, refs: PptxStyleRefs) {
  const format = refs.lineFormat;
  if (!format) return shapeStroke(ln, theme, refs.strokeColor);
  const styleLine = matchTagBlocks(format.xml, "a:ln")[0];
  const inherited = shapeStroke(styleLine, format.theme, refs.strokeColor);
  if (!ln) return inherited;
  if (matchTagBlocks(ln.body, "a:noFill").length) return {};
  const direct = shapeStroke(ln, theme, inherited.strokeColor, inherited.strokeWidth);
  const result = { ...inherited, ...direct };
  if (matchTagBlocks(ln.body, "a:solidFill").length) delete result.strokeGradient;
  if (matchTagBlocks(ln.body, "a:prstDash").length && !direct.dashStyle) delete result.dashStyle;
  return result;
}

function shapeStroke(
  ln: ReturnType<typeof matchTagBlocks>[number] | undefined,
  theme: PptxThemeColors,
  fallback?: string,
  inheritedWidth = 1,
) {
  const hasExplicitLnNoFill = ln ? matchTagBlocks(ln.body, "a:noFill").length > 0 : false;

  const strokeGradient = ln && !hasExplicitLnNoFill ? parseGradientFill(ln.body, theme) : null;
  const doubleStroke = ln && getXmlAttr(ln.header, "cmpd") === "dbl";
  const strokeGeometry = ln ? parseStrokeGeometry(ln.header, ln.body) : undefined;
  const strokeColor =
    strokeGradient?.stops[0]?.color ??
    (ln ? extractSolidFillColor(ln.body, theme) : undefined) ??
    (hasExplicitLnNoFill ? undefined : fallback);
  const lnW = ln ? emuToPt(getXmlAttr(ln.header, "w"), 0) : 0;
  const dashStyle = parseDashStyle(ln?.body);
  return {
    ...(strokeColor
      ? { strokeColor, strokeWidth: lnW > 0 ? Math.max(0.5, lnW) : inheritedWidth }
      : {}),
    ...(strokeGradient ? { strokeGradient } : {}),
    ...(doubleStroke ? { doubleStroke: true } : {}),
    ...(strokeGeometry ? { strokeGeometry } : {}),
    ...(dashStyle ? { dashStyle } : {}),
  };
}
