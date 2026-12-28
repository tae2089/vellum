import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import {
  mergeBulletStyleProps,
  type PptxBulletStyleProps,
  parseBulletStyleProps,
} from "./pptx-bullet-utils.js";
import { findDirectXmlChildren, getThemeFontScheme, parsePptxRunFonts } from "./pptx-font-utils.js";
import { emuToPt } from "./pptx-helpers.js";
import { type PptxParaSpacing, parseParaSpacing } from "./pptx-text/para-layout.js";
import { parsePptxTabStops } from "./pptx-text-layout.js";
import { type PptxThemeColors, resolveDrawingColor } from "./pptx-theme.js";
import type { PptxBoxInsets, PptxParagraph, PptxTabStop, PptxTextBox } from "./pptx-types.js";
import { type BodyTextOptions, bodyTextOptions } from "./pptx-word-art.js";

export interface PptxLevelStyle extends PptxBulletStyleProps, PptxParaSpacing {
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  fontFamily?: string;
  eastAsiaFont?: string;
  csFont?: string;
  align?: PptxParagraph["align"];
  marginLeft?: number;
  marginRight?: number;
  indent?: number;
  tabStops?: PptxTabStop[];
  defTabSz?: number;
}

export type PptxLevelStyleMap = Map<number, PptxLevelStyle>;

export interface PptxPlaceholderStyle {
  levels: PptxLevelStyleMap;
  anchor?: "t" | "ctr" | "b";
  bodyText?: BodyTextOptions;
  insets?: PptxBoxInsets;
}

export interface PptxTextStyleCascade {
  defaultLevels: PptxLevelStyleMap;
  titleLevels: PptxLevelStyleMap;
  bodyLevels: PptxLevelStyleMap;
  otherLevels: PptxLevelStyleMap;
  layoutByIdx: Map<string, PptxPlaceholderStyle>;
  layoutByType: Map<string, PptxPlaceholderStyle>;
}

function parseAlignAttr(val: string | null): PptxParagraph["align"] | undefined {
  if (val === "dist") return "distributed";
  if (val === "ctr") return "center";
  if (val === "r") return "right";
  if (val === "l") return "left";
  if (val === "just" || val === "justLow") return "justify";
  return undefined;
}

/** `xsd:boolean` allows `1`/`true` and `0`/`false`; anything else leaves the value inherited. */
export function parseXmlBool(val: string | null): boolean | undefined {
  if (val === "1" || val === "true") return true;
  if (val === "0" || val === "false") return false;
  return undefined;
}

function applyDefRPr(out: PptxLevelStyle, body: string, theme: PptxThemeColors): void {
  const defRPr = matchTagBlocks(body, "a:defRPr")[0];
  if (!defRPr) return;
  const sz = Number.parseInt(getXmlAttr(defRPr.header, "sz") ?? "0", 10);
  if (sz > 0) out.fontSize = sz / 100;
  const bold = parseXmlBool(getXmlAttr(defRPr.header, "b"));
  if (bold !== undefined) out.bold = bold;
  const italic = parseXmlBool(getXmlAttr(defRPr.header, "i"));
  if (italic !== undefined) out.italic = italic;
  const fill = findDirectXmlChildren(defRPr.body).find((c) => c.tag === "a:solidFill");
  const color = fill ? resolveDrawingColor(fill.body, theme) : null;
  if (color) out.color = color;
  const fonts = parsePptxRunFonts(defRPr.body, theme);
  if (fonts.fontFamily) out.fontFamily = fonts.fontFamily;
  if (fonts.eastAsiaFont) out.eastAsiaFont = fonts.eastAsiaFont;
  if (fonts.csFont) out.csFont = fonts.csFont;
}

function parseSingleLevelStyle(
  header: string,
  body: string,
  theme: PptxThemeColors,
  rels?: ReadonlyMap<string, string>,
): PptxLevelStyle {
  const out: PptxLevelStyle = {
    ...parseBulletStyleProps(body, theme, rels),
    ...parseParaSpacing(body),
  };
  const align = parseAlignAttr(getXmlAttr(header, "algn"));
  if (align) out.align = align;
  const marL = emuToPt(getXmlAttr(header, "marL"), -1);
  if (marL >= 0) out.marginLeft = marL;
  const marR = emuToPt(getXmlAttr(header, "marR"), -1);
  if (marR >= 0) out.marginRight = marR;
  const indentRaw = getXmlAttr(header, "indent");
  const indentNum = indentRaw !== null ? Number.parseInt(indentRaw, 10) : Number.NaN;
  if (Number.isFinite(indentNum)) out.indent = indentNum / 12700;
  const defTabSz = emuToPt(getXmlAttr(header, "defTabSz"), -1);
  if (defTabSz > 0) out.defTabSz = defTabSz;
  const tabStops = parsePptxTabStops(body);
  if (tabStops) out.tabStops = tabStops;
  applyDefRPr(out, body, theme);
  return out;
}

function parseLstStyle(
  xml: string,
  theme: PptxThemeColors,
  rels?: ReadonlyMap<string, string>,
): PptxLevelStyleMap {
  const map: PptxLevelStyleMap = new Map();
  if (!xml) return map;
  const defPPr = matchTagBlocks(xml, "a:defPPr")[0];
  if (defPPr) map.set(-1, parseSingleLevelStyle(defPPr.header, defPPr.body, theme, rels));
  for (let lvl = 1; lvl <= 9; lvl++) {
    const blk = matchTagBlocks(xml, `a:lvl${lvl}pPr`)[0];
    if (blk) map.set(lvl - 1, parseSingleLevelStyle(blk.header, blk.body, theme, rels));
  }
  return map;
}

function mergeLevelStyle(base: PptxLevelStyle, override: PptxLevelStyle): PptxLevelStyle {
  return mergeBulletStyleProps(base, override);
}

function mergeLevelMaps(base: PptxLevelStyleMap, override: PptxLevelStyleMap): PptxLevelStyleMap {
  const out: PptxLevelStyleMap = new Map(base);
  for (const [k, v] of override) {
    const prev = out.get(k);
    out.set(k, prev ? mergeLevelStyle(prev, v) : v);
  }
  return out;
}

/** Parses `<a:bodyPr>` anchor, `wrap="none"`, `vert`, `numCol`, `normAutofit/@fontScale`, and insets. (#669, #972, #1474, #1574, #1588) */
export function parseBodyPr(txBodyXml: string): {
  bodyText?: BodyTextOptions;
  anchor?: "t" | "ctr" | "b";
  insets?: PptxBoxInsets;
  noWrap?: boolean;
  vert?: string;
  numCol?: number;
  fontScale?: number;
} {
  const bodyPr = matchTagBlocks(txBodyXml, "a:bodyPr")[0];
  if (!bodyPr) return {};
  const rawAnchor = getXmlAttr(bodyPr.header, "anchor");
  const anchor =
    rawAnchor === "ctr" || rawAnchor === "b" || rawAnchor === "t" ? rawAnchor : undefined;
  const noWrap = getXmlAttr(bodyPr.header, "wrap")?.toLowerCase() === "none";
  const rawVert = getXmlAttr(bodyPr.header, "vert");
  const vert = rawVert && rawVert !== "horz" ? rawVert : undefined;
  const colRaw = Number.parseInt(getXmlAttr(bodyPr.header, "numCol") ?? "", 10);
  const numCol = Number.isFinite(colRaw) && colRaw > 1 ? colRaw : undefined;
  const autofit = matchTagBlocks(bodyPr.body, "a:normAutofit")[0];
  const scaleRaw = autofit
    ? Number.parseInt(getXmlAttr(autofit.header, "fontScale") ?? "", 10)
    : Number.NaN;
  const fontScale =
    Number.isFinite(scaleRaw) && scaleRaw > 0 && scaleRaw < 100000 ? scaleRaw / 100000 : undefined;
  const readIns = (attr: string, fallback: number) => {
    const raw = getXmlAttr(bodyPr.header, attr);
    if (raw === null) return fallback;
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) && n >= 0 ? n / 12700 : fallback;
  };
  const hasAny = ["lIns", "tIns", "rIns", "bIns"].some(
    (a) => getXmlAttr(bodyPr.header, a) !== null,
  );
  return {
    ...(anchor ? { anchor } : {}),
    bodyText: bodyTextOptions(bodyPr.header, bodyPr.body),
    ...(noWrap ? { noWrap: true } : {}),
    ...(vert ? { vert } : {}),
    ...(numCol ? { numCol } : {}),
    ...(fontScale !== undefined ? { fontScale } : {}),
    ...(hasAny
      ? {
          insets: {
            left: readIns("lIns", 7.2),
            top: readIns("tIns", 3.6),
            right: readIns("rIns", 7.2),
            bottom: readIns("bIns", 3.6),
          },
        }
      : {}),
  };
}

/** Builds cascading text style table from `presentation.xml`, `slideMaster`, and `slideLayout`. (#669) */
export function buildPptxTextStyleCascade(
  presXml: string,
  masterXml: string,
  layoutXml: string,
  theme: PptxThemeColors,
  masterRels?: ReadonlyMap<string, string>,
  layoutRels?: ReadonlyMap<string, string>,
): PptxTextStyleCascade {
  const defaultLst = matchTagBlocks(presXml, "p:defaultTextStyle")[0]?.body ?? "";
  const defaultLevels = parseLstStyle(defaultLst, theme);
  const txStyles = matchTagBlocks(masterXml, "p:txStyles")[0]?.body ?? "";
  const titleLevels = mergeLevelMaps(
    defaultLevels,
    parseLstStyle(matchTagBlocks(txStyles, "p:titleStyle")[0]?.body ?? "", theme, masterRels),
  );
  const bodyLevels = mergeLevelMaps(
    defaultLevels,
    parseLstStyle(matchTagBlocks(txStyles, "p:bodyStyle")[0]?.body ?? "", theme, masterRels),
  );
  const otherLevels = mergeLevelMaps(
    defaultLevels,
    parseLstStyle(matchTagBlocks(txStyles, "p:otherStyle")[0]?.body ?? "", theme, masterRels),
  );
  const layoutByIdx = new Map<string, PptxPlaceholderStyle>();
  const layoutByType = new Map<string, PptxPlaceholderStyle>();
  for (const sp of matchTagBlocks(layoutXml, "p:sp")) {
    const ph = matchTagBlocks(sp.body, "p:ph")[0];
    if (!ph) continue;
    const type = getXmlAttr(ph.header, "type");
    const idx = getXmlAttr(ph.header, "idx");
    const txBody = matchTagBlocks(sp.body, "p:txBody")[0]?.body ?? "";
    const lstStyle = matchTagBlocks(txBody, "a:lstStyle")[0]?.body ?? "";
    const style: PptxPlaceholderStyle = {
      levels: parseLstStyle(lstStyle, theme, layoutRels),
      ...parseBodyPr(txBody),
    };
    if (idx) layoutByIdx.set(idx, style);
    if (type) layoutByType.set(type, style);
  }
  return { defaultLevels, titleLevels, bodyLevels, otherLevels, layoutByIdx, layoutByType };
}

function applyMapLevel(
  base: PptxLevelStyle,
  map: PptxLevelStyleMap | undefined,
  lvl: number,
): PptxLevelStyle {
  if (!map) return base;
  const def = map.get(-1);
  const specific = map.get(lvl);
  let out = def ? mergeLevelStyle(base, def) : base;
  if (specific) out = mergeLevelStyle(out, specific);
  return out;
}

function seedThemeFonts(theme: PptxThemeColors | undefined, isTitle: boolean): PptxLevelStyle {
  const scheme = getThemeFontScheme(theme);
  if (!scheme) return {};
  const group = isTitle ? scheme.major : scheme.minor;
  return {
    ...(group.latin ? { fontFamily: group.latin } : {}),
    ...(group.ea ? { eastAsiaFont: group.ea } : {}),
    ...(group.cs ? { csFont: group.cs } : {}),
  };
}

/** Resolves inherited level style for a shape placeholder (`title`/`ctrTitle`/`body`/`subTitle`/other). (#669) */
export function resolveInheritedLevelStyle(
  cascade: PptxTextStyleCascade | undefined,
  phRef: { type: string | null; idx: string | null } | null,
  lvl: number,
  fontRefColor?: string,
  shapeLstStyleXml?: string,
  theme?: PptxThemeColors,
): PptxLevelStyle {
  const isTitle = phRef?.type === "title" || phRef?.type === "ctrTitle";
  let merged: PptxLevelStyle = seedThemeFonts(theme, isTitle);
  if (cascade) {
    const isBody = phRef?.type === "body" || phRef?.type === "subTitle" || Boolean(phRef?.idx);
    const masterMap = isTitle
      ? cascade.titleLevels
      : isBody
        ? cascade.bodyLevels
        : cascade.otherLevels;
    const layoutPh =
      (phRef?.idx ? cascade.layoutByIdx.get(phRef.idx) : undefined) ??
      (phRef?.type ? cascade.layoutByType.get(phRef.type) : undefined);
    merged = applyMapLevel(applyMapLevel(merged, masterMap, lvl), layoutPh?.levels, lvl);
  }
  if (shapeLstStyleXml && theme) {
    merged = applyMapLevel(merged, parseLstStyle(shapeLstStyleXml, theme), lvl);
  }
  if (!merged.color && fontRefColor) merged.color = fontRefColor;
  return merged;
}

export function isVerticalTextBox(vert: string | undefined): boolean {
  return vert === "vert" || vert === "eaVert" || vert === "vert270" || vert === "mongolianVert";
}

export function resolveTextBoxFrame(box: PptxTextBox) {
  const ins = box.insets ?? { left: 7.2, top: 3.6, right: 7.2, bottom: 3.6 };
  const isVert = isVerticalTextBox(box.vert);
  const layW = isVert ? box.height : box.width;
  const layH = isVert ? box.width : box.height;
  const originX = isVert ? box.x + (box.width - layW) / 2 : box.x;
  const originY = isVert ? box.y + (box.height - layH) / 2 : box.y;
  const innerX = originX + ins.left;
  const innerW = Math.max(24, layW - ins.left - ins.right);
  const innerH = Math.max(12, layH - ins.top - ins.bottom);
  const cols = Math.max(1, box.numCol ?? 1);
  const colGap = cols > 1 ? 12 : 0;
  const colW = cols > 1 ? Math.max(24, (innerW - colGap * (cols - 1)) / cols) : innerW;
  return { innerX, startY: originY + ins.top, innerH, cols, colGap, colW };
}

export function computeAlignedLineX(
  textLeft: number,
  availW: number,
  visualW: number,
  align: PptxTextBox["paragraphs"][number]["align"],
  noWrap: boolean,
): number {
  // With wrapping off a long line spills past the box on the side(s) its alignment leaves open.
  const room = noWrap ? availW - visualW : Math.max(0, availW - visualW);
  if (align === "center") return textLeft + room / 2;
  if (align === "right") return textLeft + room;
  return textLeft;
}

export function distributeLinesIntoColumns<
  T extends { x: number; y: number; height: number; markerX?: number },
>(lines: T[], startY: number, innerH: number, colW: number, colGap: number, cols: number): void {
  let colIdx = 0;
  let colY = startY;
  for (const line of lines) {
    if (colY + line.height > startY + innerH && colIdx < cols - 1) {
      colIdx += 1;
      colY = startY;
    }
    const dx = colIdx * (colW + colGap);
    line.x += dx;
    if (line.markerX !== undefined) line.markerX += dx;
    line.y = colY;
    colY += line.height;
  }
}
