import { getXmlAttr, matchTagBlocks, normalizeHexColor } from "../docx-xml.js";
import type { DocxRunEffects } from "./run-effects.js";

export type ShadingPattern = NonNullable<DocxRunEffects["shadingPattern"]>;

/** What paragraphs and cells carry to be drawn over their fill (#3368). */
export interface Patterned {
  shadingPattern?: ShadingPattern;
}

/**
 * The pattern of a `w:shd`: `null` where it states there is none, which wins over an
 * inherited one, and `undefined` without a `w:shd`.
 */
export function parseShadingPattern(xml: string): ShadingPattern | null | undefined {
  const shd = matchTagBlocks(xml, "w:shd")[0];
  if (!shd) return;
  const pattern = getXmlAttr(shd.header, "w:val");
  if (!pattern || pattern === "clear" || pattern === "nil") return null;
  return { pattern, color: normalizeHexColor(getXmlAttr(shd.header, "w:color")) ?? "#000000" };
}
