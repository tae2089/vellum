import type { LayoutLine } from "../docx-layout-types.js";
import type { DocxParagraph, DocxRun } from "../docx-types.js";

/**
 * The paragraph that is left after its first lines, ready to be wrapped again for a column
 * of another width. Indents and markers of the first line are not repeated.
 */
export function remainingParagraph(block: DocxParagraph, lines: LayoutLine[]): DocxParagraph {
  const runs: DocxRun[] = [];
  for (const [i, line] of lines.entries()) {
    const last = runs.at(-1);
    const separator = i > 0 ? (line.joinBefore ?? "\n") : "";
    if (last && separator) runs[runs.length - 1] = { ...last, text: last.text + separator };
    for (const { x: _x, width: _width, ...run } of line.runs) runs.push(run);
  }
  return { ...block, runs, firstLineIndent: 0, listMarker: undefined, pageBreakBefore: false };
}
