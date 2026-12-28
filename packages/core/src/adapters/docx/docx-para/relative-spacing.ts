import { computeDocxLineHeight } from "../docx-style-props.js";
import type { DocxLineSpacing } from "../docx-types.js";
import { getXmlAttr, isOnValue, matchTagBlocks, parseMeasure, resolveToggle } from "../docx-xml.js";
import { relativeLength } from "./indent.js";

/** Word print-layout automatic paragraph spacing is 14pt, or 5pt in legacy compatibility mode. */
export function paragraphAutoSpace(settings: string): number {
  const compat = matchTagBlocks(settings, "w:compat")[0]?.body ?? "";
  return resolveToggle(compat, "w:doNotUseHTMLParagraphAutoSpacing") ? 5 : 14;
}

export function resolveParagraphSpacing(
  pPr: string,
  fontSize: number,
  lineSpacing: DocxLineSpacing | undefined,
  before: number,
  after: number,
  autoSpace: number,
) {
  const header = matchTagBlocks(pPr, "w:spacing")[0]?.header ?? "";
  const lineHeight = computeDocxLineHeight(fontSize, lineSpacing);
  const space = (edge: "before" | "after", fallback: number) => {
    const auto = getXmlAttr(header, `w:${edge}Autospacing`);
    if (auto !== null && isOnValue(auto)) return autoSpace;
    const lines = relativeLength(header, `w:${edge}Lines`, lineHeight);
    if (lines !== undefined) return lines;
    const twips = parseMeasure(getXmlAttr(header, `w:${edge}`));
    return Number.isFinite(twips) ? twips / 20 : fallback;
  };
  return { spaceBefore: space("before", before), spaceAfter: space("after", after) };
}
