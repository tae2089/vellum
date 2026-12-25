import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { emuToPt } from "./pptx-helpers.js";
import { type PptxThemeColors, resolveDrawingColor } from "./pptx-theme.js";
import type { PptxBoxInsets, PptxParagraph } from "./pptx-types.js";

export interface PptxLevelStyle {
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  align?: PptxParagraph["align"];
  listMarker?: string;
  buNone?: boolean;
  buAutoNum?: string;
  marginLeft?: number;
  indent?: number;
}

export type PptxLevelStyleMap = Map<number, PptxLevelStyle>;

export interface PptxPlaceholderStyle {
  levels: PptxLevelStyleMap;
  anchor?: "t" | "ctr" | "b";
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
  if (val === "ctr") return "center";
  if (val === "r") return "right";
  if (val === "l") return "left";
  return undefined;
}

function applyDefRPr(out: PptxLevelStyle, body: string, theme: PptxThemeColors): void {
  const defRPr = matchTagBlocks(body, "a:defRPr")[0];
  if (!defRPr) return;
  const sz = Number.parseInt(getXmlAttr(defRPr.header, "sz") ?? "0", 10);
  if (sz > 0) out.fontSize = sz / 100;
  const b = getXmlAttr(defRPr.header, "b");
  if (b === "1" || b === "0") out.bold = b === "1";
  if (getXmlAttr(defRPr.header, "i") === "1") out.italic = true;
  const fill = matchTagBlocks(defRPr.body, "a:solidFill")[0];
  const color = fill ? resolveDrawingColor(fill.body, theme) : null;
  if (color) out.color = color;
}

function parseSingleLevelStyle(
  header: string,
  body: string,
  theme: PptxThemeColors,
): PptxLevelStyle {
  const out: PptxLevelStyle = {};
  const align = parseAlignAttr(getXmlAttr(header, "algn"));
  if (align) out.align = align;
  const marL = emuToPt(getXmlAttr(header, "marL"), -1);
  if (marL >= 0) out.marginLeft = marL;
  const indentRaw = getXmlAttr(header, "indent");
  const indentNum = indentRaw !== null ? Number.parseInt(indentRaw, 10) : Number.NaN;
  if (Number.isFinite(indentNum)) out.indent = indentNum / 12700;
  if (matchTagBlocks(body, "a:buNone").length > 0) out.buNone = true;
  const buChar = matchTagBlocks(body, "a:buChar")[0];
  if (buChar) {
    const ch = getXmlAttr(buChar.header, "char");
    const cp = ch ? (ch.codePointAt(0) ?? 0) : 0;
    out.listMarker = ch && (cp < 0xe000 || cp > 0xf8ff) ? ch : "•";
  }
  const buAuto = matchTagBlocks(body, "a:buAutoNum")[0];
  if (buAuto) out.buAutoNum = getXmlAttr(buAuto.header, "type") ?? "arabicPeriod";
  applyDefRPr(out, body, theme);
  return out;
}

function parseLstStyle(xml: string, theme: PptxThemeColors): PptxLevelStyleMap {
  const map: PptxLevelStyleMap = new Map();
  if (!xml) return map;
  const defPPr = matchTagBlocks(xml, "a:defPPr")[0];
  if (defPPr) map.set(-1, parseSingleLevelStyle(defPPr.header, defPPr.body, theme));
  for (let lvl = 1; lvl <= 9; lvl++) {
    const blk = matchTagBlocks(xml, `a:lvl${lvl}pPr`)[0];
    if (blk) map.set(lvl - 1, parseSingleLevelStyle(blk.header, blk.body, theme));
  }
  return map;
}

function mergeLevelStyle(base: PptxLevelStyle, override: PptxLevelStyle): PptxLevelStyle {
  return {
    ...base,
    ...override,
    ...(override.buNone ? { listMarker: undefined, buAutoNum: undefined } : {}),
  };
}

function mergeLevelMaps(base: PptxLevelStyleMap, override: PptxLevelStyleMap): PptxLevelStyleMap {
  const out: PptxLevelStyleMap = new Map(base);
  for (const [k, v] of override) {
    const prev = out.get(k);
    out.set(k, prev ? mergeLevelStyle(prev, v) : v);
  }
  return out;
}

/** Parses `<a:bodyPr>` anchor, `wrap="none"`, and text box insets (`lIns`/`tIns`/`rIns`/`bIns`). (#669, #972) */
export function parseBodyPr(txBodyXml: string): {
  anchor?: "t" | "ctr" | "b";
  insets?: PptxBoxInsets;
  noWrap?: boolean;
} {
  const bodyPr = matchTagBlocks(txBodyXml, "a:bodyPr")[0];
  if (!bodyPr) return {};
  const rawAnchor = getXmlAttr(bodyPr.header, "anchor");
  const anchor =
    rawAnchor === "ctr" || rawAnchor === "b" || rawAnchor === "t" ? rawAnchor : undefined;
  const noWrap = getXmlAttr(bodyPr.header, "wrap")?.toLowerCase() === "none";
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
    ...(noWrap ? { noWrap: true } : {}),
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
): PptxTextStyleCascade {
  const defaultLst = matchTagBlocks(presXml, "p:defaultTextStyle")[0]?.body ?? "";
  const defaultLevels = parseLstStyle(defaultLst, theme);
  const txStyles = matchTagBlocks(masterXml, "p:txStyles")[0]?.body ?? "";
  const titleLevels = mergeLevelMaps(
    defaultLevels,
    parseLstStyle(matchTagBlocks(txStyles, "p:titleStyle")[0]?.body ?? "", theme),
  );
  const bodyLevels = mergeLevelMaps(
    defaultLevels,
    parseLstStyle(matchTagBlocks(txStyles, "p:bodyStyle")[0]?.body ?? "", theme),
  );
  const otherLevels = mergeLevelMaps(
    defaultLevels,
    parseLstStyle(matchTagBlocks(txStyles, "p:otherStyle")[0]?.body ?? "", theme),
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
      levels: parseLstStyle(lstStyle, theme),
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

/** Resolves inherited level style for a shape placeholder (`title`/`ctrTitle`/`body`/`subTitle`/other). (#669) */
export function resolveInheritedLevelStyle(
  cascade: PptxTextStyleCascade | undefined,
  phRef: { type: string | null; idx: string | null } | null,
  lvl: number,
  fontRefColor?: string,
  shapeLstStyleXml?: string,
  theme?: PptxThemeColors,
): PptxLevelStyle {
  let merged: PptxLevelStyle = {};
  if (cascade) {
    const isTitle = phRef?.type === "title" || phRef?.type === "ctrTitle";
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
