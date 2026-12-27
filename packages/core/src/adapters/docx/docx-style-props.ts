import type {
  DocxBorderEdge,
  DocxLineSpacing,
  DocxParagraph,
  DocxParagraphBorders,
  DocxRun,
  DocxRunStyle,
  DocxStyleDef,
} from "./docx-types.js";
import { getXmlAttr, matchTagBlocks, normalizeHexColor } from "./docx-xml.js";

/** Complete ECMA-376 ST_HighlightColor palette (all 16 Word highlight colors, #1455). */
export const WORD_HIGHLIGHT_MAP: Record<string, string> = {
  yellow: "#fef08a",
  green: "#86efac",
  cyan: "#67e8f9",
  magenta: "#f0abfc",
  blue: "#93c5fd",
  red: "#fca5a5",
  darkblue: "#1e3a8a",
  darkcyan: "#155e75",
  darkgreen: "#14532d",
  darkmagenta: "#701a75",
  darkred: "#7f1d1d",
  darkyellow: "#854d0e",
  darkgray: "#6b7280",
  lightgray: "#d1d5db",
  black: "#000000",
  white: "#ffffff",
};

function parseFlag(xml: string, tag: string): boolean | undefined {
  const block = matchTagBlocks(xml, tag)[0];
  if (!block) return undefined;
  const val = getXmlAttr(block.header, "w:val")?.toLowerCase();
  return val !== "false" && val !== "0" && val !== "none";
}

function parseIntXml(xml: string, tag: string, attr: string): number {
  const block = matchTagBlocks(xml, tag)[0];
  const raw = block ? getXmlAttr(block.header, attr) : null;
  return raw !== null ? Number.parseInt(raw, 10) : Number.NaN;
}

export function parseShadingFill(xml: string): string | undefined {
  const shd = matchTagBlocks(xml, "w:shd")[0];
  if (!shd) return undefined;
  const fill = getXmlAttr(shd.header, "w:fill")?.toLowerCase();
  if (!fill || fill === "auto" || fill === "none") return undefined;
  return normalizeHexColor(fill) ?? undefined;
}

export function parseBorderEdge(xml: string, tag: string): DocxBorderEdge | undefined {
  const edge = matchTagBlocks(xml, tag)[0];
  if (!edge) return undefined;
  const val = getXmlAttr(edge.header, "w:val")?.toLowerCase();
  if (!val || val === "none" || val === "nil") return undefined;
  const rawColor = getXmlAttr(edge.header, "w:color");
  const color = normalizeHexColor(rawColor) ?? "#111827";
  const szRaw = Number.parseInt(getXmlAttr(edge.header, "w:sz") ?? "4", 10);
  const sizePt = Number.isFinite(szRaw) && szRaw > 0 ? Math.max(0.5, szRaw / 8) : 0.75;
  return { color, sizePt, ...(val !== "single" ? { style: val } : {}) };
}

export function parseParagraphBorders(pPrXml: string): DocxParagraphBorders | undefined {
  const bdr = matchTagBlocks(pPrXml, "w:pBdr")[0]?.body;
  if (!bdr) return undefined;
  const top = parseBorderEdge(bdr, "w:top");
  const bottom = parseBorderEdge(bdr, "w:bottom");
  const left = parseBorderEdge(bdr, "w:left") ?? parseBorderEdge(bdr, "w:start");
  const right = parseBorderEdge(bdr, "w:right") ?? parseBorderEdge(bdr, "w:end");
  const between = parseBorderEdge(bdr, "w:between");
  if (!top && !bottom && !left && !right && !between) return undefined;
  return {
    ...(between ? { between } : {}),
    ...(top ? { top } : {}),
    ...(bottom ? { bottom } : {}),
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
  };
}

function parseUnderlineDetails(rPrXml: string): {
  underline?: boolean;
  underlineStyle?: string;
  underlineColor?: string;
} {
  const uBlock = matchTagBlocks(rPrXml, "w:u")[0];
  if (!uBlock) return {};
  const val = getXmlAttr(uBlock.header, "w:val")?.toLowerCase();
  if (val === "none" || val === "false" || val === "0") return { underline: false };
  const color = normalizeHexColor(getXmlAttr(uBlock.header, "w:color")) ?? undefined;
  return {
    underline: true,
    ...(val && val !== "single" ? { underlineStyle: val } : {}),
    ...(color ? { underlineColor: color } : {}),
  };
}

function parseRunMetricsProps(rPrXml: string): Partial<DocxStyleDef> {
  const spRaw = parseIntXml(rPrXml, "w:spacing", "w:val");
  const scaleRaw = parseIntXml(rPrXml, "w:w", "w:val");
  const posRaw = parseIntXml(rPrXml, "w:position", "w:val");
  const textBorder = parseBorderEdge(rPrXml, "w:bdr");
  const emRaw = getXmlAttr(matchTagBlocks(rPrXml, "w:em")[0]?.header ?? "", "w:val")?.toLowerCase();
  const emphasisMark = emRaw && emRaw !== "none" ? emRaw : undefined;
  return {
    ...(Number.isFinite(spRaw) && spRaw !== 0 ? { charSpacingPt: spRaw / 20 } : {}),
    ...(Number.isFinite(scaleRaw) && scaleRaw > 0 && scaleRaw !== 100
      ? { charScalePct: scaleRaw }
      : {}),
    ...(Number.isFinite(posRaw) && posRaw !== 0 ? { positionPt: posRaw / 2 } : {}),
    ...(textBorder ? { textBorder } : {}),
    ...(emphasisMark ? { emphasisMark } : {}),
  };
}

/** Parses extended run formatting props used in both style defs and direct `<w:rPr>` (#1217, #1455, #1583, #1708). */
export function parseExtraRunProps(rPrXml: string): Partial<DocxStyleDef> {
  const u = parseUnderlineDetails(rPrXml);
  const strike = parseFlag(rPrXml, "w:strike");
  const doubleStrike = parseFlag(rPrXml, "w:dstrike");
  const effects: Partial<DocxStyleDef> = {};
  for (const flag of ["emboss", "imprint", "shadow"] as const) {
    const value = parseFlag(rPrXml, `w:${flag}`);
    if (value !== undefined) effects[flag] = value;
  }
  const outline = parseFlag(rPrXml, "w:outline");
  const hlRaw = getXmlAttr(
    matchTagBlocks(rPrXml, "w:highlight")[0]?.header ?? "",
    "w:val",
  )?.toLowerCase();
  const highlight = hlRaw ? WORD_HIGHLIGHT_MAP[hlRaw] : undefined;
  const shading = parseShadingFill(rPrXml);
  return {
    ...u,
    ...effects,
    ...(strike !== undefined ? { strike } : {}),
    ...(doubleStrike !== undefined ? { doubleStrike } : {}),
    ...(outline !== undefined ? { outline } : {}),
    ...(highlight ? { highlight } : {}),
    ...(shading ? { shading } : {}),
    ...parseRunMetricsProps(rPrXml),
  };
}

function pickDefined<T>(primary: T | undefined, fallback: T | undefined): T | undefined {
  return primary !== undefined ? primary : fallback;
}

/** Merges extended run properties from `parseExtraRunProps` over an inherited `DocxStyleDef`. */
export function applyExtraRunProps(rPrXml: string, styleDef?: DocxStyleDef): Partial<DocxRunStyle> {
  const e = parseExtraRunProps(rPrXml);
  const s = styleDef;
  const underlineStyle = pickDefined(e.underlineStyle, s?.underlineStyle);
  const underlineColor = pickDefined(e.underlineColor, s?.underlineColor);
  const doubleStrike = pickDefined(e.doubleStrike, s?.doubleStrike);
  const emphasisMark = pickDefined(e.emphasisMark, s?.emphasisMark);
  const outline = pickDefined(e.outline, s?.outline);
  const shading = pickDefined(e.shading, s?.shading);
  const charSpacingPt = pickDefined(e.charSpacingPt, s?.charSpacingPt);
  const charScalePct = pickDefined(e.charScalePct, s?.charScalePct);
  const positionPt = pickDefined(e.positionPt, s?.positionPt);
  const textBorder = pickDefined(e.textBorder, s?.textBorder);
  const out: Partial<DocxRunStyle> = {
    underline: e.underline ?? Boolean(s?.underline),
    strike: e.strike ?? Boolean(s?.strike),
    highlight: e.highlight ?? s?.highlight ?? null,
  };
  for (const flag of ["emboss", "imprint", "shadow"] as const) {
    if (e[flag] ?? s?.[flag]) out[flag] = true;
  }
  if (doubleStrike) out.doubleStrike = true;
  if (underlineStyle) out.underlineStyle = underlineStyle;
  if (underlineColor) out.underlineColor = underlineColor;
  if (emphasisMark) out.emphasisMark = emphasisMark;
  if (outline) out.outline = true;
  if (shading) out.shading = shading;
  if (charSpacingPt) out.charSpacingPt = charSpacingPt;
  if (charScalePct && charScalePct !== 100) out.charScalePct = charScalePct;
  if (positionPt) out.positionPt = positionPt;
  if (textBorder) out.textBorder = textBorder;
  return out;
}

/** Merges optional `<w:rStyle>` character style over paragraph style definition (#1455). */
export function mergeRunCharStyle(
  rPrXml: string,
  styles: ReadonlyMap<string, DocxStyleDef>,
  styleDef?: DocxStyleDef,
): DocxStyleDef | undefined {
  const rStyleId = getXmlAttr(matchTagBlocks(rPrXml, "w:rStyle")[0]?.header ?? "", "w:val");
  const rStyle = rStyleId ? styles.get(rStyleId) : undefined;
  if (!rStyle) return styleDef;
  return { ...styleDef, ...rStyle, headingLevel: styleDef?.headingLevel ?? null };
}

/** Parses `<w:spacing w:line="..." w:lineRule="auto|exact|atLeast"/>` (#1216). */
export function parseLineSpacing(pPrXml: string): DocxLineSpacing | undefined {
  const sp = matchTagBlocks(pPrXml, "w:spacing")[0];
  if (!sp) return undefined;
  const lineRaw = Number.parseInt(getXmlAttr(sp.header, "w:line") ?? "", 10);
  if (!Number.isFinite(lineRaw) || lineRaw <= 0) return undefined;
  const ruleRaw = getXmlAttr(sp.header, "w:lineRule")?.toLowerCase();
  const rule: DocxLineSpacing["rule"] =
    ruleRaw === "exact" ? "exact" : ruleRaw === "atleast" ? "atLeast" : "auto";
  return { line: lineRaw, rule };
}

/** Computes line height in points respecting `auto`, `exact`, and `atLeast` rules (#1216). */
export function computeDocxLineHeight(maxFont: number, lineSpacing?: DocxLineSpacing): number {
  const base = maxFont * 1.45;
  if (!lineSpacing) return base;
  if (lineSpacing.rule === "exact") return Math.max(6, lineSpacing.line / 20);
  if (lineSpacing.rule === "atLeast") return Math.max(base, lineSpacing.line / 20);
  return base * (lineSpacing.line / 240);
}

/** Parses `<w:framePr w:dropCap="drop|margin" w:lines="N"/>` (#1705). */
export function parseDropCap(pPrXml: string): { lines: number } | undefined {
  const fr = matchTagBlocks(pPrXml, "w:framePr")[0];
  if (!fr) return undefined;
  const dc = getXmlAttr(fr.header, "w:dropCap")?.toLowerCase();
  if (dc !== "drop" && dc !== "margin") return undefined;
  const linesRaw = Number.parseInt(getXmlAttr(fr.header, "w:lines") ?? "3", 10);
  return { lines: Number.isFinite(linesRaw) && linesRaw > 0 ? linesRaw : 3 };
}

function parseFrame(xml: string): DocxParagraph["frame"] {
  const header = matchTagBlocks(xml, "w:framePr")[0]?.header;
  if (!header || parseDropCap(xml)) return;
  const pt = (attr: string, fallback = 0) => {
    const raw = Number.parseInt(getXmlAttr(header, attr) ?? "", 10);
    return Number.isFinite(raw) ? raw / 20 : fallback;
  };
  const width = pt("w:w");
  if (width <= 0) return;
  const horizontal = getXmlAttr(header, "w:hAnchor"),
    vertical = getXmlAttr(header, "w:vAnchor");
  return {
    width,
    height: Math.max(0, pt("w:h")),
    x: pt("w:x"),
    y: pt("w:y"),
    horizontal: horizontal === "page" || horizontal === "text" ? horizontal : "margin",
    vertical: vertical === "page" || vertical === "margin" ? vertical : "text",
    horizontalSpace: Math.max(0, pt("w:hSpace", 6)),
    verticalSpace: Math.max(0, pt("w:vSpace", 4)),
    wrap: getXmlAttr(header, "w:wrap") !== "none",
  };
}

/** Parses style-inheritable flow flags (`pageBreakBefore`, `keepNext`, `keepLines`, `contextualSpacing`). */
export function parseParaFlowFlags(
  pPrXml: string,
  styleDef?: DocxStyleDef,
): {
  pageBreakBefore?: boolean;
  keepNext?: boolean;
  keepLines?: boolean;
  contextualSpacing?: boolean;
  frame?: DocxParagraph["frame"];
} {
  const frame = parseFrame(pPrXml);
  const pb = parseFlag(pPrXml, "w:pageBreakBefore") ?? styleDef?.pageBreakBefore;
  const kn = parseFlag(pPrXml, "w:keepNext") ?? styleDef?.keepNext;
  const kl = parseFlag(pPrXml, "w:keepLines") ?? styleDef?.keepLines;
  const cs = parseFlag(pPrXml, "w:contextualSpacing") ?? styleDef?.contextualSpacing;
  return {
    ...(frame ? { frame } : {}),
    ...(pb ? { pageBreakBefore: true } : {}),
    ...(kn ? { keepNext: true } : {}),
    ...(kl ? { keepLines: true } : {}),
    ...(cs ? { contextualSpacing: true } : {}),
  };
}

export interface ParagraphMeta {
  bidi?: boolean;
  headingLevel: number | null;
  align: DocxParagraph["align"];
  styleId?: string;
  indentLeft: number;
  indentRight?: number;
  firstLineIndent: number;
  tabs?: DocxParagraph["tabs"];
  spaceBefore: number;
  spaceAfter: number;
  lineSpacing?: DocxParagraph["lineSpacing"];
  keepNext?: boolean;
  keepLines?: boolean;
  contextualSpacing?: boolean;
  frame?: DocxParagraph["frame"];
  dropCap?: DocxParagraph["dropCap"];
  shading?: string;
  borders?: DocxParagraph["borders"];
  pageBreakBefore?: boolean;
  defaultFontSize: number;
  listMarker?: string;
  listSuffix?: "nothing" | "space" | "tab";
}

export function createParagraphFromMeta(
  runs: DocxRun[],
  meta: ParagraphMeta,
  isFirst: boolean,
): DocxParagraph {
  const {
    pageBreakBefore,
    firstLineIndent,
    listMarker,
    dropCap,
    spaceBefore,
    headingLevel,
    ...rest
  } = meta;
  return {
    ...rest,
    kind: "paragraph",
    runs,
    headingLevel: isFirst ? headingLevel : null,
    spaceBefore: isFirst ? spaceBefore : 0,
    ...(isFirst && firstLineIndent !== 0 ? { firstLineIndent } : {}),
    ...(isFirst && listMarker ? { listMarker } : {}),
    ...(isFirst && pageBreakBefore ? { pageBreakBefore: true } : {}),
    ...(isFirst && dropCap ? { dropCap } : {}),
  };
}

/** Resolves paragraph left/start/right/end indent, shading, borders, lineSpacing, and dropCap (#1216, #1582, #1705). */
export function parseParagraphBoxProps(
  pPrXml: string,
  styleDef: DocxStyleDef,
): {
  indentLeft: number;
  indentRight?: number;
  shading?: string;
  borders?: DocxParagraphBorders;
  lineSpacing?: DocxLineSpacing;
  dropCap?: { lines: number };
} {
  const lRaw = parseIntXml(pPrXml, "w:ind", "w:left");
  const sRaw = parseIntXml(pPrXml, "w:ind", "w:start");
  const indentLeft = Number.isFinite(lRaw)
    ? lRaw / 20
    : Number.isFinite(sRaw)
      ? sRaw / 20
      : (styleDef.indentLeft ?? 0);
  const rRaw = parseIntXml(pPrXml, "w:ind", "w:right");
  const eRaw = parseIntXml(pPrXml, "w:ind", "w:end");
  const indentRight = Number.isFinite(rRaw)
    ? rRaw / 20
    : Number.isFinite(eRaw)
      ? eRaw / 20
      : styleDef.indentRight;
  const shading = parseShadingFill(pPrXml) ?? styleDef.paraShading;
  const borders = parseParagraphBorders(pPrXml) ?? styleDef.paraBorders;
  const lineSpacing = parseLineSpacing(pPrXml) ?? styleDef.lineSpacing;
  const dropCap = parseDropCap(pPrXml);
  return {
    indentLeft,
    ...(indentRight && indentRight > 0 ? { indentRight } : {}),
    ...(shading ? { shading } : {}),
    ...(borders ? { borders } : {}),
    ...(lineSpacing ? { lineSpacing } : {}),
    ...(dropCap ? { dropCap } : {}),
  };
}
