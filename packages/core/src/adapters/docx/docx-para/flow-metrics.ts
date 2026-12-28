import { layoutParagraphIntoLines } from "../docx-layout-extras.js";
import type { DocxBlock, DocxParagraph } from "../docx-types.js";
import { keepNextGroupHeight, paragraphSpacing } from "./keep-next.js";

/**
 * Space round a paragraph and the room it needs to stay whole or with the next one
 * (#1699, #1700). Of the space after one paragraph and before the next, Word keeps the
 * larger, unless the document asks for both (#3722).
 */
export function resolveParaFlowMetrics(
  block: DocxParagraph,
  prevBlock: DocxBlock | undefined,
  nextBlock: DocxBlock | undefined,
  origX: number,
  curY: number,
  effWidth: number,
  following?: readonly DocxBlock[],
  maxGroupHeight = Infinity,
  addSpacing = false,
): { effBefore: number; effAfter: number; needKeepHeight: number } {
  const above =
    !addSpacing && prevBlock?.kind === "paragraph" && !prevBlock.frame
      ? paragraphSpacing(prevBlock, block, "after")
      : 0;
  const effBefore = Math.max(0, paragraphSpacing(block, prevBlock, "before") - above);
  const effAfter = paragraphSpacing(block, nextBlock, "after");
  if (!block.keepNext && !block.keepLines) return { effBefore, effAfter, needKeepHeight: 0 };
  const ownHeight = layoutParagraphIntoLines(block, origX, curY, effWidth).totalHeight;
  const next = block.keepNext && nextBlock ? (following ?? [nextBlock]) : [];
  const needKeepHeight = next.length
    ? keepNextGroupHeight(
        block,
        next,
        effWidth,
        ownHeight,
        maxGroupHeight,
        layoutParagraphIntoLines,
        addSpacing,
      )
    : block.keepLines
      ? ownHeight
      : 0;
  return { effBefore, effAfter, needKeepHeight };
}
