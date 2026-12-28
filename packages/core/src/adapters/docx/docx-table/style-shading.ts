import { getXmlAttr, matchTagBlocks, normalizeHexColor } from "../docx-xml.js";

/**
 * The fill a table style states in `xml`: a colour, "" where it clears the one it would
 * inherit (#3435), or nothing.
 */
export function tableStyleFill(xml: string): string | undefined {
  const shd = matchTagBlocks(xml, "w:shd")[0];
  if (!shd) return;
  const fill = getXmlAttr(shd.header, "w:fill")?.toLowerCase();
  const pattern = getXmlAttr(shd.header, "w:val")?.toLowerCase();
  const clear = !pattern || pattern === "clear";
  if (pattern === "nil" || ((fill === "auto" || fill === "none") && clear)) return "";
  return normalizeHexColor(fill ?? null) ?? undefined;
}
