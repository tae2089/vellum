import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import {
  mergeBulletStyleProps,
  type PptxBulletStyleProps,
  parseBulletStyleProps,
} from "../pptx-bullet-utils.js";
import { findDirectXmlChildren, parsePptxRunFonts } from "../pptx-font-utils.js";
import { emuToPt } from "../pptx-helpers.js";
import { type RunPaint, readRunPaint } from "../pptx-run-paint.js";
import { parsePptxTabStops } from "../pptx-text-layout.js";
import { type PptxThemeColors, resolveDrawingColor } from "../pptx-theme.js";
import type { PptxParagraph, PptxTabStop } from "../pptx-types.js";
import { type PptxParaSpacing, parseParaSpacing } from "./para-layout.js";

export interface PptxLevelStyle extends PptxBulletStyleProps, PptxParaSpacing {
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  underline?: boolean;
  strike?: boolean;
  capAll?: boolean;
  baseline?: number;
  /** `a:defRPr/@spc` in points, before autofit scaling. */
  letterSpacingPt?: number;
  paint?: RunPaint;
  fontFamily?: string;
  eastAsiaFont?: string;
  csFont?: string;
  align?: PptxParagraph["align"];
  marginLeft?: number;
  marginRight?: number;
  indent?: number;
  fontAlign?: string;
  tabStops?: PptxTabStop[];
  defTabSz?: number;
}

export type PptxLevelStyleMap = Map<number, PptxLevelStyle>;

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

/** The `a:rPr`/`a:defRPr` attributes that runs and list levels read alike; absent ones are omitted. */
export function parseRunDecor(header: string) {
  const u = getXmlAttr(header, "u");
  const strike = getXmlAttr(header, "strike");
  const cap = getXmlAttr(header, "cap");
  const baseline = Number.parseInt(getXmlAttr(header, "baseline") ?? "", 10);
  const spc = Number.parseInt(getXmlAttr(header, "spc") ?? "", 10);
  return {
    ...(u ? { underline: u !== "none" } : {}),
    ...(strike ? { strike: strike !== "noStrike" } : {}),
    ...(cap ? { capAll: cap.toLowerCase() === "all" } : {}),
    ...(Number.isFinite(baseline) ? { baseline } : {}),
    ...(Number.isFinite(spc) ? { letterSpacingPt: spc / 100 } : {}),
  };
}

const PAINT_FILLS = new Set(["a:solidFill", "a:gradFill", "a:noFill", "a:ln", "a:uFill"]);

function applyDefRPr(out: PptxLevelStyle, body: string, theme: PptxThemeColors): void {
  const defRPr = matchTagBlocks(body, "a:defRPr")[0];
  if (!defRPr) return;
  const sz = Number.parseInt(getXmlAttr(defRPr.header, "sz") ?? "0", 10);
  if (sz > 0) out.fontSize = sz / 100;
  const bold = parseXmlBool(getXmlAttr(defRPr.header, "b"));
  if (bold !== undefined) out.bold = bold;
  const italic = parseXmlBool(getXmlAttr(defRPr.header, "i"));
  if (italic !== undefined) out.italic = italic;
  Object.assign(out, parseRunDecor(defRPr.header));
  const children = findDirectXmlChildren(defRPr.body);
  // The key is set even when empty so this level replaces an inherited gradient or outline.
  const paints = children.some((c) => PAINT_FILLS.has(c.tag));
  if (paints || ["u", "cap", "strike"].some((name) => getXmlAttr(defRPr.header, name))) {
    out.paint = readRunPaint(defRPr.header, defRPr.body, theme).paint;
  }
  const fill = children.find((c) => c.tag === "a:solidFill");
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
  const fontAlign = getXmlAttr(header, "fontAlgn");
  if (fontAlign) out.fontAlign = fontAlign;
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

export function parseLstStyle(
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

export function mergeLevelMaps(
  base: PptxLevelStyleMap,
  override: PptxLevelStyleMap,
): PptxLevelStyleMap {
  const out: PptxLevelStyleMap = new Map(base);
  for (const [k, v] of override) {
    const prev = out.get(k);
    out.set(k, prev ? mergeBulletStyleProps(prev, v) : v);
  }
  return out;
}
