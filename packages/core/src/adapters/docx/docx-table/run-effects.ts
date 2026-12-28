import { getXmlAttr, isOnValue, matchTagBlocks, normalizeHexColor } from "../docx-xml.js";

/** Run formatting that only drawing uses; the parser just carries it. */
export interface DocxRunEffects {
  /** `w:shd` with a pattern over the fill (#2560). */
  shadingPattern?: { pattern: string; color: string };
  /** Solid `w14:textFill`, which replaces `w:color` (#2491). */
  textFillColor?: string;
  glow?: { color: string; radiusPt: number };
  /** `w:eastAsianLayout`: two lines in one, or upright characters (#2490). */
  eastAsianLayout?: { combine?: boolean; brackets?: string; vert?: boolean };
}

function srgb(xml: string): string | null {
  const header = matchTagBlocks(xml, "w14:srgbClr")[0]?.header ?? "";
  return normalizeHexColor(getXmlAttr(header, "w14:val"));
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
  };
}

export function parseRunEffects(rPr: string): DocxRunEffects {
  const fill = matchTagBlocks(rPr, "w14:textFill")[0];
  const solid = fill && matchTagBlocks(fill.body, "w14:solidFill")[0];
  const textFillColor = solid ? srgb(solid.body) : null;
  const shadingPattern = parsePattern(rPr);
  const glow = parseGlow(rPr);
  const eastAsianLayout = parseEastAsianLayout(rPr);
  return {
    ...(shadingPattern ? { shadingPattern } : {}),
    ...(textFillColor ? { textFillColor } : {}),
    ...(glow ? { glow } : {}),
    ...(eastAsianLayout ? { eastAsianLayout } : {}),
  };
}
