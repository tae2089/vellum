import type { DocxBlock, DocxParagraph } from "../docx-types.js";

const isEmpty = (block: DocxBlock | undefined): block is DocxParagraph =>
  block?.kind === "paragraph" && !block.runs.length && !block.listMarker;

const startsPage = (block: DocxBlock | undefined) =>
  block?.kind === "sectionBreak" && !block.continuous;

/**
 * Whether a page break is already made by the section that starts right after it: the empty
 * paragraph holding a section break takes no page of its own (#3722).
 */
export function sectionMakesBreak(blocks: readonly DocxBlock[], index: number): boolean {
  if (startsPage(blocks[index + 1])) return true;
  return isEmpty(blocks[index + 1]) && startsPage(blocks[index + 2]);
}

/** The empty paragraph that only holds a section break; it stays on a full page. */
export function isSectionMark(blocks: readonly DocxBlock[], index: number): boolean {
  return isEmpty(blocks[index]) && blocks[index + 1]?.kind === "sectionBreak";
}
