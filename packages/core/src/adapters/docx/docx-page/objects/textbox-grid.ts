import { layoutParagraphIntoLines } from "../../docx-layout-extras.js";
import type { LayoutLine, LayoutShape } from "../../docx-layout-types.js";
import type { DocxPageSetup, DocxParagraph } from "../../docx-types.js";
import { snapToGrid } from "../doc-grid.js";
import { TABLE_MARK, type TextboxContent } from "../textbox.js";

/** A box paragraph that opts out of the document grid (`w:snapToGrid` off). */
type GridParagraph = DocxParagraph & { offGrid?: boolean };

/** Puts the lines of one paragraph on the document grid and gives the height they take. */
export function snapLines(
  lines: LayoutLine[],
  total: number,
  paragraph: GridParagraph,
  setup: DocxPageSetup | undefined,
): number {
  const [first] = lines;
  if (!setup || !first || paragraph.offGrid) return total;
  let y = first.y;
  let added = 0;
  for (const line of lines) {
    const height = snapToGrid(line.height, setup, paragraph.lineSpacing);
    line.y = y;
    added += height - line.height;
    line.height = height;
    y += height;
  }
  return total + added;
}

/**
 * The grid the text of a box follows: none when the taller lines would no longer fit a box of
 * fixed size, which would cut text off. A box with a table is left as it was (#3427).
 */
export function textboxGrid(
  setup: DocxPageSetup | undefined,
  shape: LayoutShape,
  textbox: TextboxContent,
): DocxPageSetup | undefined {
  const { paragraphs, insets, autoFit } = textbox;
  if (!setup || textbox.tableXml.length) return undefined;
  if (autoFit) return setup;
  const width = Math.max(1, shape.width - insets.left - insets.right);
  const needed = paragraphs
    .filter((paragraph) => !paragraph.runs[0]?.text.startsWith(TABLE_MARK))
    .reduce((sum, paragraph) => {
      const { lines, totalHeight } = layoutParagraphIntoLines(paragraph, 0, 0, width);
      const height = snapLines(lines, totalHeight, paragraph, setup);
      return sum + paragraph.spaceBefore + height + paragraph.spaceAfter;
    }, 0);
  return needed + insets.top + insets.bottom <= shape.height + 0.5 ? setup : undefined;
}
