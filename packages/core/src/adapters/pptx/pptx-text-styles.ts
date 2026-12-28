import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { mergeBulletStyleProps } from "./pptx-bullet-utils.js";
import { getThemeFontScheme } from "./pptx-font-utils.js";
import {
  mergeLevelMaps,
  type PptxLevelStyle,
  type PptxLevelStyleMap,
  parseLstStyle,
  parseXmlBool,
} from "./pptx-text/level-style.js";
import {
  buildPlaceholderStyles,
  type PptxPlaceholderStyle,
} from "./pptx-text/placeholder-styles.js";
import type { PptxThemeColors } from "./pptx-theme.js";
import type { PptxBoxInsets, PptxTextBox } from "./pptx-types.js";
import { type BodyTextOptions, bodyTextOptions } from "./pptx-word-art.js";

export type { PptxLevelStyle, PptxLevelStyleMap, PptxPlaceholderStyle };
export { parseXmlBool };

export interface PptxTextStyleCascade {
  defaultLevels: PptxLevelStyleMap;
  titleLevels: PptxLevelStyleMap;
  bodyLevels: PptxLevelStyleMap;
  otherLevels: PptxLevelStyleMap;
  layoutByIdx: Map<string, PptxPlaceholderStyle>;
  layoutByType: Map<string, PptxPlaceholderStyle>;
}

function mergeLevelStyle(base: PptxLevelStyle, override: PptxLevelStyle): PptxLevelStyle {
  return mergeBulletStyleProps(base, override);
}

const DEFAULT_INSETS: PptxBoxInsets = { left: 7.2, top: 3.6, right: 7.2, bottom: 3.6 };

function writtenInsets(header: string): Partial<PptxBoxInsets> | undefined {
  const sides = [
    ["left", "lIns"],
    ["top", "tIns"],
    ["right", "rIns"],
    ["bottom", "bIns"],
  ] as const;
  const out: Partial<PptxBoxInsets> = {};
  for (const [side, attr] of sides) {
    const value = Number.parseInt(getXmlAttr(header, attr) ?? "", 10);
    if (Number.isFinite(value) && value >= 0) out[side] = value / 12700;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Parses `<a:bodyPr>` anchor, `wrap="none"`, `vert`, `numCol`, `normAutofit/@fontScale`, and insets. (#669, #972, #1474, #1574, #1588) */
export function parseBodyPr(txBodyXml: string): {
  bodyText?: BodyTextOptions;
  anchor?: "t" | "ctr" | "b";
  insets?: PptxBoxInsets;
  /** The sides that are written, which alone replace inherited ones (#3456). */
  writtenInsets?: Partial<PptxBoxInsets>;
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
  const vert = rawVert || undefined;
  const colRaw = Number.parseInt(getXmlAttr(bodyPr.header, "numCol") ?? "", 10);
  const numCol = Number.isFinite(colRaw) && colRaw > 1 ? colRaw : undefined;
  const autofit = matchTagBlocks(bodyPr.body, "a:normAutofit")[0];
  const scaleRaw = autofit
    ? Number.parseInt(getXmlAttr(autofit.header, "fontScale") ?? "", 10)
    : Number.NaN;
  const fontScale =
    Number.isFinite(scaleRaw) && scaleRaw > 0 && scaleRaw < 100000 ? scaleRaw / 100000 : undefined;
  const written = writtenInsets(bodyPr.header);
  return {
    ...(anchor ? { anchor } : {}),
    bodyText: bodyTextOptions(bodyPr.header, bodyPr.body),
    ...(noWrap ? { noWrap: true } : {}),
    ...(vert ? { vert } : {}),
    ...(numCol ? { numCol } : {}),
    ...(fontScale !== undefined ? { fontScale } : {}),
    ...(written ? { insets: { ...DEFAULT_INSETS, ...written }, writtenInsets: written } : {}),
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
  const { layoutByIdx, layoutByType } = buildPlaceholderStyles(
    masterXml,
    layoutXml,
    theme,
    masterRels,
    layoutRels,
  );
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
>(
  lines: T[],
  startY: number,
  innerH: number,
  colW: number,
  colGap: number,
  cols: number,
  rightToLeft = false,
): void {
  let colIdx = 0;
  let colY = startY;
  for (const line of lines) {
    if (colY + line.height > startY + innerH && colIdx < cols - 1) {
      colIdx += 1;
      colY = startY;
    }
    const dx = (rightToLeft ? cols - 1 - colIdx : colIdx) * (colW + colGap);
    line.x += dx;
    if (line.markerX !== undefined) line.markerX += dx;
    line.y = colY;
    colY += line.height;
  }
}
