import { decodeItems, type MathItem } from "../../office-math/items.js";
import { getXmlAttr, isOnValue, matchTagBlocks, normalizeHexColor } from "../docx-xml.js";
import { effectColor, parseTextGradient, type TextGradient } from "./text-gradient.js";

/** Run formatting that only drawing uses; the parser just carries it. */
export interface DocxRunEffects {
  /** A formula drawn with stacked fractions in place of its linear text (#3406). */
  math?: MathItem[];
  /** The run names its font itself, so line height may be measured with it (#3405). */
  measureLineFont?: boolean;
  /** `w:rFonts w:hAnsi` where it differs from the ASCII font: characters beyond ASCII (#3450). */
  hAnsiFontFamily?: string;
  /** `w:shd` with a pattern over the fill (#2560). */
  shadingPattern?: { pattern: string; color: string };
  /** Solid `w14:textFill`, which replaces `w:color` (#2491). */
  textFillColor?: string;
  /** A gradient fill; `textFillColor` is its first colour (#3720). */
  textGradient?: TextGradient;
  glow?: { color: string; radiusPt: number };
  /** `w:eastAsianLayout`: two lines in one, or upright characters (#2490). */
  eastAsianLayout?: {
    combine?: boolean;
    brackets?: string;
    vert?: boolean;
    /** Upright characters squeezed into the line height (#3370). */
    vertCompress?: boolean;
  };
}

function parsePattern(rPr: string): DocxRunEffects["shadingPattern"] {
  const header = matchTagBlocks(rPr, "w:shd")[0]?.header ?? "";
  const pattern = getXmlAttr(header, "w:val");
  if (!pattern || pattern === "clear" || pattern === "nil") return;
  return { pattern, color: normalizeHexColor(getXmlAttr(header, "w:color")) ?? "#000000" };
}

function parseGlow(rPr: string): DocxRunEffects["glow"] {
  const glow = matchTagBlocks(rPr, "w14:glow")[0];
  const color = glow && effectColor(glow.body);
  if (!color) return;
  const emu = Number(getXmlAttr(glow.header, "w14:rad") ?? 0);
  return { color, radiusPt: Number.isFinite(emu) ? emu / 12700 : 0 };
}

function parseEastAsianLayout(rPr: string): DocxRunEffects["eastAsianLayout"] {
  const header = matchTagBlocks(rPr, "w:eastAsianLayout")[0]?.header;
  if (header === undefined) return;
  const on = (name: string) => {
    const value = getXmlAttr(header, name);
    return value !== null && isOnValue(value);
  };
  const brackets = getXmlAttr(header, "w:combineBrackets");
  return {
    ...(on("w:combine") ? { combine: true } : {}),
    ...(brackets && brackets !== "none" ? { brackets } : {}),
    ...(on("w:vert") ? { vert: true } : {}),
    ...(on("w:vertCompress") ? { vertCompress: true } : {}),
  };
}

export function parseRunEffects(rPr: string): DocxRunEffects {
  const fill = matchTagBlocks(rPr, "w14:textFill")[0];
  // A gradient is shown in its first colour.
  const paint =
    fill &&
    (matchTagBlocks(fill.body, "w14:solidFill")[0] ?? matchTagBlocks(fill.body, "w14:gradFill")[0]);
  const textFillColor = paint ? effectColor(paint.body) : null;
  const textGradient = fill && parseTextGradient(fill.body);
  const shadingPattern = parsePattern(rPr);
  const glow = parseGlow(rPr);
  const eastAsianLayout = parseEastAsianLayout(rPr);
  const stacked = matchTagBlocks(rPr, "w:vellumMath")[0]?.header ?? "";
  const math = decodeItems(getXmlAttr(stacked, "w:val") ?? "");
  return {
    ...(shadingPattern ? { shadingPattern } : {}),
    ...(textFillColor ? { textFillColor } : {}),
    ...(textGradient ? { textGradient } : {}),
    ...(glow ? { glow } : {}),
    ...(eastAsianLayout ? { eastAsianLayout } : {}),
    ...(math ? { math } : {}),
  };
}
