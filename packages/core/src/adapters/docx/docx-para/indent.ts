import type { DocxRelativeParaProps } from "../docx-table/relative-style-props.js";
import { getXmlAttr, parseMeasure } from "../docx-xml.js";

export function relativeLength(units: number | undefined, basis: number): number | undefined {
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
  direct: DocxRelativeParaProps,
  inherited: DocxRelativeParaProps,
) {
  const explicitLeft = /w:(?:left|start)\s*=/i.test(header);
  const explicitRight = /w:(?:right|end)\s*=/i.test(header);
  const left = relativeLength(
    direct.indentLeftChars ?? (explicitLeft ? undefined : inherited.indentLeftChars),
    fontSize,
  );
  const right = relativeLength(
    direct.indentRightChars ?? (explicitRight ? undefined : inherited.indentRightChars),
    fontSize,
  );
  const first = readFirstLineIndent(header);
  const indentSource =
    direct.firstLineChars !== undefined || direct.hangingChars !== undefined || first !== undefined
      ? direct
      : inherited;
  const hanging = relativeLength(indentSource.hangingChars, fontSize);
  const charFirst =
    relativeLength(indentSource.firstLineChars, fontSize) ??
    (hanging === undefined ? undefined : -hanging);
  return {
    indentLeft: left ?? (explicitLeft ? box.indentLeft : (list?.left ?? box.indentLeft)),
    indentRight: right ?? box.indentRight,
    firstLineIndent: charFirst ?? first ?? list?.firstLine ?? fallbackFirstLine,
  };
}
