import { contrastRuns } from "./docx-table/auto-contrast.js";
import { parseBorderPatch, resolveBorders } from "./docx-table/paragraph-box.js";
import type {
  DocxBorderEdge,
  DocxLineSpacing,
  DocxParagraph,
  DocxParagraphBorders,
  DocxRun,
  DocxRunStyle,
  DocxStyleDef,
} from "./docx-types.js";
import {
  getXmlAttr,
  isOnValue,
  matchTagBlocks,
  normalizeHexColor,
  parseMeasure,
  readToggle,
} from "./docx-xml.js";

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

function parseIntXml(xml: string, tag: string, attr: string, perPoint?: number): number {
  const block = matchTagBlocks(xml, tag)[0];
  return parseMeasure(block ? getXmlAttr(block.header, attr) : null, perPoint);
}

export function parseShadingFill(xml: string): string | undefined {
  const shd = matchTagBlocks(xml, "w:shd")[0];
  if (!shd) return undefined;
  const fill = getXmlAttr(shd.header, "w:fill")?.toLowerCase();
  const pattern = getXmlAttr(shd.header, "w:val")?.toLowerCase();
  const empty = !fill || fill === "auto" || fill === "none";
  // "" is an explicit "no fill": it wins over an inherited colour, unlike `undefined`.
  if (pattern === "nil" || (fill && empty && (!pattern || pattern === "clear"))) return "";
  return empty ? undefined : (normalizeHexColor(fill) ?? undefined);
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

function parseUnderlineDetails(rPrXml: string): {
  underline?: boolean;
  underlineStyle?: string;
  underlineColor?: string;
} {
  const uBlock = matchTagBlocks(rPrXml, "w:u")[0];
  if (!uBlock) return {};
  const val = getXmlAttr(uBlock.header, "w:val")?.toLowerCase();
  if (val !== undefined && !isOnValue(val)) return { underline: false };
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
  const posRaw = parseIntXml(rPrXml, "w:position", "w:val", 2);
  const textBorder = parseBorderEdge(rPrXml, "w:bdr");
  const noBorder = !textBorder && matchTagBlocks(rPrXml, "w:bdr").length > 0;
  const emRaw = getXmlAttr(matchTagBlocks(rPrXml, "w:em")[0]?.header ?? "", "w:val")?.toLowerCase();
  const emphasisMark = emRaw === "none" ? "" : emRaw;
  return {
    // Zero, 100% and "none" are kept: they reset what a style set (#2769).
    ...(Number.isFinite(spRaw) ? { charSpacingPt: spRaw / 20 } : {}),
    ...(Number.isFinite(scaleRaw) && scaleRaw > 0 ? { charScalePct: scaleRaw } : {}),
    ...(Number.isFinite(posRaw) ? { positionPt: posRaw / 2 } : {}),
    ...(textBorder || noBorder ? { textBorder: textBorder ?? null } : {}),
    ...(emphasisMark !== undefined ? { emphasisMark } : {}),
  };
}

/** Parses extended run formatting props used in both style defs and direct `<w:rPr>` (#1217, #1455, #1583, #1708). */
export function parseExtraRunProps(rPrXml: string): Partial<DocxStyleDef> {
  const u = parseUnderlineDetails(rPrXml);
  const strike = readToggle(rPrXml, "w:strike");
  const doubleStrike = readToggle(rPrXml, "w:dstrike");
  const effects: Partial<DocxStyleDef> = {};
  for (const flag of ["emboss", "imprint", "shadow"] as const) {
    const value = readToggle(rPrXml, `w:${flag}`);
    if (value !== undefined) effects[flag] = value;
  }
  const outline = readToggle(rPrXml, "w:outline");
  const hlRaw = getXmlAttr(
    matchTagBlocks(rPrXml, "w:highlight")[0]?.header ?? "",
    "w:val",
  )?.toLowerCase();
  const highlight = hlRaw ? (WORD_HIGHLIGHT_MAP[hlRaw] ?? "") : undefined;
  const shading = parseShadingFill(rPrXml);
  return {
    ...u,
    ...effects,
    ...(strike !== undefined ? { strike } : {}),
    ...(doubleStrike !== undefined ? { doubleStrike } : {}),
    ...(outline !== undefined ? { outline } : {}),
    ...(highlight !== undefined ? { highlight } : {}),
    ...(shading !== undefined ? { shading } : {}),
    ...parseRunMetricsProps(rPrXml),
  };
}

function pickDefined<T>(primary: T | undefined, fallback: T | undefined): T | undefined {
  return primary !== undefined ? primary : fallback;
}

const INHERITED_VALUES = [
  "underlineStyle",
  "underlineColor",
  "emphasisMark",
  "shading",
  "charSpacingPt",
  "charScalePct",
  "positionPt",
  "textBorder",
] as const;

/** Merges extended run properties from `parseExtraRunProps` over an inherited `DocxStyleDef`. */
export function applyExtraRunProps(rPrXml: string, styleDef?: DocxStyleDef): Partial<DocxRunStyle> {
  const e = parseExtraRunProps(rPrXml);
  const s = styleDef;
  const out: Partial<DocxRunStyle> = {
    underline: e.underline ?? Boolean(s?.underline),
    strike: e.strike ?? Boolean(s?.strike),
    highlight: (e.highlight ?? s?.highlight) || null,
  };
  for (const flag of ["emboss", "imprint", "shadow", "outline", "doubleStrike"] as const) {
    if (e[flag] ?? s?.[flag]) out[flag] = true;
  }
  // An empty, zero or null direct value still replaces the style's, then is left out.
  for (const key of INHERITED_VALUES) {
    const value = pickDefined(e[key], s?.[key]);
    if (value) Object.assign(out, { [key]: value });
  }
  if (out.charScalePct === 100) delete out.charScalePct;
  return out;
}

const TOGGLE_PROPERTIES = [
  "vanish",
  "boldCs",
  "italicCs",
  "bold",
  "italic",
  "caps",
  "smallCaps",
  "strike",
  "doubleStrike",
  "emboss",
  "imprint",
  "outline",
  "shadow",
] as const;

/** Merges optional `<w:rStyle>` character style over paragraph style definition (#1455). */
export function mergeRunCharStyle(
  rPrXml: string,
  styles: ReadonlyMap<string, DocxStyleDef>,
  styleDef?: DocxStyleDef,
): DocxStyleDef | undefined {
  const rStyleId = getXmlAttr(matchTagBlocks(rPrXml, "w:rStyle")[0]?.header ?? "", "w:val");
  const rStyle = rStyleId ? styles.get(rStyleId) : undefined;
  if (!rStyle) return styleDef;
  const merged = { ...styleDef, ...rStyle, headingLevel: styleDef?.headingLevel ?? null };
  // Toggle properties set by both the paragraph and the character style cancel out (#2571).
  for (const key of TOGGLE_PROPERTIES) {
    if (styleDef?.[key] && rStyle[key]) merged[key] = false;
  }
  return merged;
}

/** Parses `<w:spacing w:line="..." w:lineRule="auto|exact|atLeast"/>` (#1216). */
export function parseLineSpacing(pPrXml: string): DocxLineSpacing | undefined {
  const sp = matchTagBlocks(pPrXml, "w:spacing")[0];
  if (!sp) return undefined;
  const lineRaw = parseMeasure(getXmlAttr(sp.header, "w:line"));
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
    const raw = parseMeasure(getXmlAttr(header, attr));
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
  suppressLineNumbers?: boolean;
  frame?: DocxParagraph["frame"];
} {
  const sl = readToggle(pPrXml, "w:suppressLineNumbers") ?? styleDef?.suppressLineNumbers;
  const frame = parseFrame(pPrXml);
  const pb = readToggle(pPrXml, "w:pageBreakBefore") ?? styleDef?.pageBreakBefore;
  const kn = readToggle(pPrXml, "w:keepNext") ?? styleDef?.keepNext;
  const kl = readToggle(pPrXml, "w:keepLines") ?? styleDef?.keepLines;
  const cs = readToggle(pPrXml, "w:contextualSpacing") ?? styleDef?.contextualSpacing;
  return {
    ...(frame ? { frame } : {}),
    ...(pb ? { pageBreakBefore: true } : {}),
    ...(kn ? { keepNext: true } : {}),
    ...(kl ? { keepLines: true } : {}),
    ...(cs ? { contextualSpacing: true } : {}),
    // Kept when false, so a derived style can turn line numbers back on.
    ...(sl !== undefined ? { suppressLineNumbers: sl } : {}),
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
  kinsoku?: boolean;
  wordWrap?: boolean;
  listMarkerAlign?: DocxParagraph["listMarkerAlign"];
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
    listMarkerAlign,
    dropCap,
    spaceBefore,
    headingLevel,
    ...rest
  } = meta;
  return {
    ...rest,
    kind: "paragraph",
    runs: contrastRuns(runs, meta.shading),
    headingLevel: isFirst ? headingLevel : null,
    spaceBefore: isFirst ? spaceBefore : 0,
    ...(isFirst && firstLineIndent !== 0 ? { firstLineIndent } : {}),
    ...(isFirst && listMarker ? { listMarker } : {}),
    ...(isFirst && listMarker && listMarkerAlign ? { listMarkerAlign } : {}),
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
  const borders = resolveBorders(styleDef.paraBorders, parseBorderPatch(pPrXml));
  const lineSpacing = parseLineSpacing(pPrXml) ?? styleDef.lineSpacing;
  const dropCap = parseDropCap(pPrXml);
  return {
    indentLeft,
    ...(indentRight ? { indentRight } : {}),
    ...(shading ? { shading } : {}),
    ...(borders ? { borders } : {}),
    ...(lineSpacing ? { lineSpacing } : {}),
    ...(dropCap ? { dropCap } : {}),
  };
}
