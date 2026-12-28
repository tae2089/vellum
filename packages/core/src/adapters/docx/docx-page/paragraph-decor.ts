import { pushParagraphBox } from "../docx-layout-extras.js";
import type { DocxBlock, DocxParagraph } from "../docx-types.js";
import type { Fragment } from "./line-flow.js";

/** `w:space` of a border edge, unless a neighbor with the same borders shares it (#2855). */
export function borderSpace(
  block: DocxParagraph,
  side: "top" | "bottom",
  neighbor?: DocxBlock,
): number {
  const space = block.borders?.[side]?.spacePt ?? 0;
  if (!space || neighbor?.kind !== "paragraph") return space;
  return JSON.stringify(neighbor.borders) === JSON.stringify(block.borders) ? 0 : space;
}

/** Whether a line of the part runs past a box `width` wide, as lines below a float do (#3412). */
function sticksOut(part: Fragment, width: number): boolean {
  const right = part.left + width + 0.5;
  return part.page.lines.some(
    (line) =>
      line.y >= part.top - 0.5 &&
      line.y < part.bottom &&
      line.columnX === part.left &&
      line.runs.some((run) => line.x + run.x + run.width > right),
  );
}

/** One shading and border box for each part of a paragraph (#2954). */
export function boxFragments(
  block: DocxParagraph,
  fragments: Fragment[],
  start: Pick<Fragment, "page" | "left" | "width">,
  prevBlock?: DocxBlock,
): void {
  if (!block.shading && !block.borders && !("shadingPattern" in block && block.shadingPattern))
    return;
  for (const [i, part] of fragments.entries()) {
    // A float beside the first part narrows its box while its text stays beside it; later
    // parts take their column.
    const first = part.page === start.page && part.left === start.left;
    const width = first && !sticksOut(part, start.width) ? start.width : part.width;
    const prev = i ? undefined : prevBlock;
    pushParagraphBox(part.page, block, part.left, width, part.top, part.bottom, prev);
  }
}
