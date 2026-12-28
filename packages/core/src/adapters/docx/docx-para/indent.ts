import type { DocxRelativeParaProps } from "../docx-table/relative-style-props.js";
import { getXmlAttr, parseMeasure } from "../docx-xml.js";

function readRelativeUnits(header: string, attr: string): number | undefined {
  const value = getXmlAttr(header, attr);
  return value && /^-?\d+$/.test(value.trim()) ? Number(value) : undefined;
}

export function relativePoints(units: number | undefined, basis: number): number | undefined {
  // Word writes 0 to switch the unit off, so the absolute or list value can apply.
  return units && Number.isSafeInteger(units) ? (units * basis) / 100 : undefined;
}

export function relativeLength(header: string, attr: string, basis: number): number | undefined {
  return relativePoints(readRelativeUnits(header, attr), basis);
}

function directIndentFields(header: string): DocxRelativeParaProps {
  return {
    indentLeftChars:
      readRelativeUnits(header, "w:leftChars") ?? readRelativeUnits(header, "w:startChars"),
    indentRightChars:
      readRelativeUnits(header, "w:rightChars") ?? readRelativeUnits(header, "w:endChars"),
    firstLineChars: readRelativeUnits(header, "w:firstLineChars"),
    hangingChars: readRelativeUnits(header, "w:hangingChars"),
  };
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
  direct: DocxRelativeParaProps = directIndentFields(header),
  inherited: DocxRelativeParaProps = {},
) {
  const explicitLeft = /w:(?:left|start)\s*=/i.test(header);
  const explicitRight = /w:(?:right|end)\s*=/i.test(header);
  const left = relativePoints(
    direct.indentLeftChars ?? (explicitLeft ? undefined : inherited.indentLeftChars),
    fontSize,
  );
  const right = relativePoints(
    direct.indentRightChars ?? (explicitRight ? undefined : inherited.indentRightChars),
    fontSize,
  );
  const first = readFirstLineIndent(header);
  const indentSource =
    direct.firstLineChars !== undefined || direct.hangingChars !== undefined || first !== undefined
      ? direct
      : inherited;
  const hanging = relativePoints(indentSource.hangingChars, fontSize);
  const charFirst =
    relativePoints(indentSource.firstLineChars, fontSize) ??
    (hanging === undefined ? undefined : -hanging);
  return {
    indentLeft: left ?? (explicitLeft ? box.indentLeft : (list?.left ?? box.indentLeft)),
    indentRight: right ?? box.indentRight,
    firstLineIndent: charFirst ?? first ?? list?.firstLine ?? fallbackFirstLine,
  };
}
