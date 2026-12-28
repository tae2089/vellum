import { getXmlAttr, parseMeasure } from "../docx-xml.js";

export function readFirstLineIndent(header: string): number | undefined {
  const firstLine = parseMeasure(getXmlAttr(header, "w:firstLine"));
  if (Number.isFinite(firstLine)) return firstLine / 20;
  const hanging = parseMeasure(getXmlAttr(header, "w:hanging"));
  return Number.isFinite(hanging) ? -hanging / 20 : undefined;
}
