import type { ParagraphMeta } from "../docx-style-props.js";
import type { DocxBlock } from "../docx-types.js";

/** Gives the drawings of a paragraph its alignment, and in a cell its indents. */
export function stampParagraphMedia(
  blocks: DocxBlock[],
  meta: ParagraphMeta,
  inCell: boolean,
): DocxBlock[] {
  return blocks.map((block) => {
    if (block.kind !== "chart" && block.kind !== "shape" && block.kind !== "image") return block;
    if (block.kind === "image" && block.floating) return block;
    return {
      ...block,
      ...(meta.align !== "left" && block.kind !== "shape" ? { align: meta.align } : {}),
      ...(inCell ? { indentPt: meta.indentLeft, indentRightPt: meta.indentRight } : {}),
    };
  });
}
