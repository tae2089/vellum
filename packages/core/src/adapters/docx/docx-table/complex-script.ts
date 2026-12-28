import type { DocxStyleDef } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks, parseMeasure, readToggle } from "../docx-xml.js";

const RUN_FONTS = /<w:rFonts(?=[\s/>])[^>]*>/;

/** `w:rFonts w:cs`, the font of complex-script text (#3441). */
function complexScriptFont(rPr: string): string | undefined {
  return getXmlAttr(RUN_FONTS.exec(rPr)?.[0] ?? "", "w:cs") || undefined;
}

/** Puts the complex-script font where the engine reads the font of a run. */
function fontView(rPr: string, font: string): string {
  return rPr.replace(RUN_FONTS, (tag) =>
    tag
      .replace(/\s+w:(?:ascii|hAnsi)=(?:"[^"]*"|'[^']*')/g, "")
      .replace("<w:rFonts", () => `<w:rFonts w:ascii="${font}"`),
  );
}

/** `w:rtl`/`w:cs` and the `szCs`, `bCs`, `iCs` values a run property block sets (#2600). */
export function parseComplexScriptProps(rPr: string): Partial<DocxStyleDef> {
  const rtl = readToggle(rPr, "w:rtl");
  const cs = readToggle(rPr, "w:cs");
  const size =
    parseMeasure(getXmlAttr(matchTagBlocks(rPr, "w:szCs")[0]?.header ?? "", "w:val"), 2) / 2;
  const bold = readToggle(rPr, "w:bCs");
  const italic = readToggle(rPr, "w:iCs");
  const complex = rtl || cs ? true : (rtl ?? cs);
  const font = complexScriptFont(rPr);
  return {
    ...(font ? { fontFamilyCs: font } : {}),
    ...(complex !== undefined ? { complexScript: complex } : {}),
    ...(size > 0 ? { fontSizeCs: size } : {}),
    ...(bold !== undefined ? { boldCs: bold } : {}),
    ...(italic !== undefined ? { italicCs: italic } : {}),
  };
}

/**
 * The run as the text engine should read it: a complex-script run takes its size,
 * weight and slant from `szCs`, `bCs` and `iCs`, so they replace the Latin ones.
 */
export function scriptView(
  rPr: string,
  styleDef: DocxStyleDef | undefined,
): { rPr: string; style: DocxStyleDef | undefined } {
  const direct = parseComplexScriptProps(rPr).complexScript;
  if (!(direct ?? styleDef?.complexScript)) return { rPr, style: styleDef };
  const font = complexScriptFont(rPr) ?? styleDef?.fontFamilyCs;
  return {
    rPr: (font ? fontView(rPr, font) : rPr)
      .replace(/<w:(?:sz|b|i)(?=[\s/>])[^>]*>/g, "")
      .replace(/<w:(sz|b|i)Cs(?=[\s/>])/g, "<w:$1"),
    style: styleDef && {
      ...styleDef,
      fontFamily: font ?? styleDef.fontFamily,
      hAnsiFontFamily: undefined,
      fontSize: styleDef.fontSizeCs,
      bold: styleDef.boldCs ?? false,
      italic: styleDef.italicCs ?? false,
    },
  };
}
