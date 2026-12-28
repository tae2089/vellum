import { getXmlAttr, isOnValue, matchTagBlocks } from "../docx-xml.js";

/**
 * The relative indent and spacing a paragraph style states, in hundredths of a character
 * or line (#3365). An explicit 0 or "off" is kept, so that it overrides `w:basedOn`.
 */
export interface DocxRelativeParaProps {
  indentLeftChars?: number;
  indentRightChars?: number;
  firstLineChars?: number;
  hangingChars?: number;
  beforeLines?: number;
  afterLines?: number;
  beforeAutospacing?: boolean;
  afterAutospacing?: boolean;
}

const NUMBERS = [
  ["indentLeftChars", "w:ind", "w:leftChars", "w:startChars"],
  ["indentRightChars", "w:ind", "w:rightChars", "w:endChars"],
  ["firstLineChars", "w:ind", "w:firstLineChars"],
  ["hangingChars", "w:ind", "w:hangingChars"],
  ["beforeLines", "w:spacing", "w:beforeLines"],
  ["afterLines", "w:spacing", "w:afterLines"],
] as const;

export function parseRelativeParaProps(pPr: string): DocxRelativeParaProps {
  const header = (tag: string) => matchTagBlocks(pPr, tag)[0]?.header ?? "";
  const props: DocxRelativeParaProps = {};
  for (const [key, tag, ...names] of NUMBERS) {
    const value = names.map((name) => getXmlAttr(header(tag), name)).find((v) => v !== null);
    if (value && /^-?\d+$/.test(value.trim())) props[key] = Number(value);
  }
  for (const edge of ["before", "after"] as const) {
    const value = getXmlAttr(header("w:spacing"), `w:${edge}Autospacing`);
    if (value !== null) props[`${edge}Autospacing`] = isOnValue(value);
  }
  return props;
}
