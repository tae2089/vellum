import { getXmlAttr, parseMeasure } from "../docx-xml.js";

export function relativeLength(header: string, attr: string, basis: number): number | undefined {
  const val = getXmlAttr(header, attr);
  if (!val || !/^-?\d+$/.test(val.trim())) return undefined;
  const units = Number(val);
  // Word writes 0 to switch the unit off, so that the absolute value beside it applies.
  return units && Number.isSafeInteger(units) ? (units * basis) / 100 : undefined;
}

export function readFirstLineIndent(header: string): number | undefined {
  const firstLine = parseMeasure(getXmlAttr(header, "w:firstLine"));
  if (Number.isFinite(firstLine)) return firstLine / 20;
  const hanging = parseMeasure(getXmlAttr(header, "w:hanging"));
  return Number.isFinite(hanging) ? -hanging / 20 : undefined;
}

export function resolveParagraphIndent(
  header: string,
  fontSize: number,
  box: { indentLeft: number; indentRight?: number },
  list: { left?: number; firstLine?: number } | undefined,
  fallbackFirstLine: number,
) {
  const explicitLeft = /w:(?:left|start)\s*=/i.test(header);
  const left = relativeLength(header, "w:leftChars", fontSize);
  const right = relativeLength(header, "w:rightChars", fontSize);
  const first = relativeLength(header, "w:firstLineChars", fontSize);
  const hanging = relativeLength(header, "w:hangingChars", fontSize);
  const charFirst = first ?? (hanging === undefined ? undefined : -hanging);
  return {
    indentLeft: left ?? (explicitLeft ? box.indentLeft : (list?.left ?? box.indentLeft)),
    indentRight: right ?? box.indentRight,
    firstLineIndent:
      charFirst ?? readFirstLineIndent(header) ?? list?.firstLine ?? fallbackFirstLine,
  };
}
