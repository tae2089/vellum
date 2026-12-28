import { decodeItems, type MathItem } from "../../office-math/items.js";
import { getXmlAttr, isOnValue, matchTagBlocks, normalizeHexColor } from "../docx-xml.js";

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

/** The first colour in `xml`, as `#rrggbbaa` when `w14:alpha`, a transparency, thins it. */
function srgb(xml: string): string | null {
  const block = matchTagBlocks(xml, "w14:srgbClr")[0];
  const color = normalizeHexColor(getXmlAttr(block?.header ?? "", "w14:val"));
  const alpha = matchTagBlocks(block?.body ?? "", "w14:alpha")[0]?.header ?? "";
  const thinned = Number(getXmlAttr(alpha, "w14:val") ?? 0) / 100_000;
  if (!color || !(thinned > 0 && thinned <= 1)) return color;
  return `${color}${Math.round((1 - thinned) * 255)
    .toString(16)
    .padStart(2, "0")}`;
}

function parsePattern(rPr: string): DocxRunEffects["shadingPattern"] {
  const header = matchTagBlocks(rPr, "w:shd")[0]?.header ?? "";
  const pattern = getXmlAttr(header, "w:val");
  if (!pattern || pattern === "clear" || pattern === "nil") return;
  return { pattern, color: normalizeHexColor(getXmlAttr(header, "w:color")) ?? "#000000" };
}

function parseGlow(rPr: string): DocxRunEffects["glow"] {
  const glow = matchTagBlocks(rPr, "w14:glow")[0];
  const color = glow && srgb(glow.body);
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
  const textFillColor = paint ? srgb(paint.body) : null;
  const shadingPattern = parsePattern(rPr);
  const glow = parseGlow(rPr);
  const eastAsianLayout = parseEastAsianLayout(rPr);
  const stacked = matchTagBlocks(rPr, "w:vellumMath")[0]?.header ?? "";
  const math = decodeItems(getXmlAttr(stacked, "w:val") ?? "");
  return {
    ...(shadingPattern ? { shadingPattern } : {}),
    ...(textFillColor ? { textFillColor } : {}),
    ...(glow ? { glow } : {}),
    ...(eastAsianLayout ? { eastAsianLayout } : {}),
    ...(math ? { math } : {}),
  };
}
