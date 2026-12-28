import { graphemes } from "../../../graphemes.js";
import type { LayoutLine, LayoutShape } from "../docx-layout-types.js";
import { estimateTextWidth } from "../docx-metrics.js";
import type { DocxParagraph } from "../docx-types.js";
import { TABLE_MARK, type TextboxContent } from "./textbox.js";

/** Room a stacked letter takes, in font sizes. */
const PITCH = 1.15;

/** The paragraphs to stack; a table of the box gives those of its cells, in order (#3715). */
function stackedParagraphs({ paragraphs, tables = [] }: TextboxContent): DocxParagraph[] {
  return paragraphs.flatMap((paragraph) => {
    const mark = paragraph.runs[0]?.text;
    if (!mark?.startsWith(TABLE_MARK)) return [paragraph];
    const table = tables[Number(mark.slice(1))];
    return table?.rows.flat().flatMap((cell) => cell.paragraphs) ?? [];
  });
}

/**
 * `wordArtVert` stacks upright letters: one column for each paragraph, from the right. A column
 * too long for the box closes up, so that no letter is cut off (#3544).
 */
export function stackedContent(shape: LayoutShape, textbox: TextboxContent): LayoutLine[] {
  const { insets, anchor } = textbox;
  const top = shape.y + insets.top;
  const height = Math.max(1, shape.height - insets.top - insets.bottom);
  const columns = stackedParagraphs(textbox).map((paragraph) =>
    paragraph.runs.flatMap((run) => [...graphemes(run.text)].map((text) => ({ text, run }))),
  );
  const widths = columns.map(
    (letters) => Math.max(0, ...letters.map(({ run }) => run.style.fontSize)) * PITCH,
  );
  const used = widths.reduce((sum, width) => sum + width, 0);
  const free = shape.width - insets.left - insets.right - used;
  let right = shape.x + shape.width - insets.right;
  right -= anchor === "ctr" ? free / 2 : anchor === "b" ? free : 0;
  return columns.flatMap((letters, i) => {
    const width = widths[i] ?? 0;
    right -= width;
    const natural = letters.reduce((sum, { run }) => sum + run.style.fontSize * PITCH, 0);
    const scale = Math.min(1, height / Math.max(1, natural));
    let y = top;
    return letters.map(({ text, run }, at): LayoutLine => {
      const step = run.style.fontSize * PITCH * scale;
      const own = estimateTextWidth(text, run.style);
      const line: LayoutLine = {
        x: right,
        y,
        width,
        height: step,
        align: "left",
        // Letters of one column read as one word when searched.
        ...(at ? { joinBefore: "" as const } : {}),
        runs: [{ text, x: (width - own) / 2, width: own, style: run.style }],
      };
      y += step;
      return line;
    });
  });
}
