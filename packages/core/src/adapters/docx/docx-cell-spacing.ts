import type { DocxCellMargins } from "./docx-types.js";
import { getXmlAttr, matchTagBlocks, parseMeasure } from "./docx-xml.js";

function length(header: string) {
  const type = getXmlAttr(header, "w:type");
  if (type === "nil") return 0;
  if (type && type !== "dxa") return;
  const twips = parseMeasure(getXmlAttr(header, "w:w"));
  if (Number.isFinite(twips) && twips >= 0) return twips / 20;
}

export function parseCellMargins(
  xml: string,
  tag: "w:tcMar" | "w:tblCellMar",
  base?: DocxCellMargins,
) {
  const margin = matchTagBlocks(xml, tag)[0];
  if (!margin) return base;
  const result = { ...base };
  for (const edge of ["top", "bottom", "left", "right", "start", "end"] as const) {
    const part = matchTagBlocks(margin.body, `w:${edge}`)[0];
    if (!part) continue;
    const value = length(part.header);
    if (value !== undefined)
      result[edge === "start" ? "left" : edge === "end" ? "right" : edge] = value;
  }
  return result;
}

export function parseCellSpacing(xml: string) {
  const tag = matchTagBlocks(xml, "w:tblCellSpacing")[0];
  return tag ? length(tag.header) : undefined;
}
