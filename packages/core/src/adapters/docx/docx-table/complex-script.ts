import type { DocxStyleDef } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks, parseMeasure, readToggle } from "../docx-xml.js";

/** `w:rtl`/`w:cs` and the `szCs`, `bCs`, `iCs` values a run property block sets (#2600). */
export function parseComplexScriptProps(rPr: string): Partial<DocxStyleDef> {
  const rtl = readToggle(rPr, "w:rtl");
  const cs = readToggle(rPr, "w:cs");
  const size =
    parseMeasure(getXmlAttr(matchTagBlocks(rPr, "w:szCs")[0]?.header ?? "", "w:val"), 2) / 2;
  const bold = readToggle(rPr, "w:bCs");
  const italic = readToggle(rPr, "w:iCs");
  const complex = rtl || cs ? true : (rtl ?? cs);
  return {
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
  return {
    rPr: rPr
      .replace(/<w:(?:sz|b|i)(?=[\s/>])[^>]*>/g, "")
      .replace(/<w:(sz|b|i)Cs(?=[\s/>])/g, "<w:$1"),
    style: styleDef && {
      ...styleDef,
      fontSize: styleDef.fontSizeCs,
      bold: styleDef.boldCs ?? false,
      italic: styleDef.italicCs ?? false,
    },
  };
}
