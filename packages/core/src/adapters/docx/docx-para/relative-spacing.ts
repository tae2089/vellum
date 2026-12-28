import { computeDocxLineHeight } from "../docx-style-props.js";
import type { DocxLineSpacing } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks, parseMeasure } from "../docx-xml.js";
import { relativeLength } from "./indent.js";

export function resolveParagraphSpacing(
  pPr: string,
  fontSize: number,
  lineSpacing: DocxLineSpacing | undefined,
  before: number,
  after: number,
) {
  const header = matchTagBlocks(pPr, "w:spacing")[0]?.header ?? "";
  const lineHeight = computeDocxLineHeight(fontSize, lineSpacing);
  const space = (edge: "before" | "after", fallback: number) => {
    const lines = relativeLength(header, `w:${edge}Lines`, lineHeight);
    if (lines !== undefined) return lines;
    const twips = parseMeasure(getXmlAttr(header, `w:${edge}`));
    return Number.isFinite(twips) ? twips / 20 : fallback;
  };
  return { spaceBefore: space("before", before), spaceAfter: space("after", after) };
}
