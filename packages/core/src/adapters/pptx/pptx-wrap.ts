import { ellipsizeOverflow } from "./pptx-text/overflow-ellipsis.js";
import { pushParagraphLines } from "./pptx-text/paragraph-lines.js";
import { presetTextBox } from "./pptx-text/text-rect.js";
import { estimatePptxTextWidth, wrapPptxRuns } from "./pptx-text/wrap-runs.js";
import type { PptxPositionedRun, PptxTextMeasurer } from "./pptx-text-layout.js";
import { distributeLinesIntoColumns, resolveTextBoxFrame } from "./pptx-text-styles.js";
import type { PptxTextBox } from "./pptx-types.js";
import { placeBodyText, textLayoutBox } from "./pptx-word-art.js";

export type { PptxPositionedRun, PptxTextMeasurer };
export { estimatePptxTextWidth };

export interface PptxLaidOutLine {
  x: number;
  y: number;
  width: number;
  height: number;
  runs: PptxPositionedRun[];
  text: string;
  align?: PptxTextBox["paragraphs"][number]["align"];
  justifyTargetWidth?: number;
  marginRight?: number;
  fontAlign?: string;
  listMarker?: string;
  bulletColor?: string;
  bulletFontSize?: number;
  bulletImagePath?: string;
  markerX?: number;
  softWrap?: boolean;
  droppedSpaceBefore?: boolean;
  hasTabs?: boolean;
  positioned?: boolean;
  /** Not painted: it lies below the box of an ellipsis overflow. */
  hidden?: boolean;
  /** What is painted instead of `runs`, such as the line ending in "…". */
  paintRuns?: PptxLaidOutLine["runs"];
}

/** Lays out all paragraphs inside a PPTX text box with real font measurement, spacing, columns, vertical text & alignment (#669, #1574, #1588, #1612). */
export function layoutPptxTextBoxLines(
  shape: PptxTextBox,
  measure: PptxTextMeasurer = estimatePptxTextWidth,
): PptxLaidOutLine[] {
  const box = presetTextBox(textLayoutBox(shape));
  const f = resolveTextBoxFrame(box);
  const out: PptxLaidOutLine[] = [];
  let cursorY = f.startY;
  for (const para of box.paragraphs) {
    cursorY = pushParagraphLines(
      para,
      f.innerX,
      f.colW,
      cursorY,
      out,
      Boolean(box.noWrap),
      measure,
    );
  }
  let contentH: number;
  if (f.cols > 1 && out.length > 1) {
    const rtl = box.bodyText?.rtlCol;
    distributeLinesIntoColumns(out, f.startY, f.innerH, f.colW, f.colGap, f.cols, rtl);
    // The anchor places the tallest column; the others stay level with it.
    contentH = Math.max(...out.map((line) => line.y + line.height)) - f.startY;
  } else {
    contentH = placeBodyText(box, out, f, measure) ?? cursorY - f.startY;
  }
  if (box.bodyText?.ellipsis && f.cols === 1) {
    contentH = ellipsizeOverflow(out, f, measure) ?? contentH;
  }
  // Text that overflows keeps its anchor: upward from the bottom, both ways from the middle.
  const room = f.innerH - contentH;
  const shift = box.anchor === "ctr" ? room / 2 : box.anchor === "b" ? room : 0;
  if (shift !== 0) for (const line of out) line.y += shift;
  // The frame is turned clockwise, so reversing the order stacks lines from the left (#2822).
  if (box.vert === "mongolianVert") {
    for (const line of out) line.y = 2 * f.startY + f.innerH - line.y - line.height;
  }
  return out;
}

/** Wraps plain text for a PPTX table cell without horizontal squashing. */
export function wrapPptxCellText(
  text: string,
  maxWidth: number,
  fontSize: number,
  bold: boolean,
): string[] {
  const widths = { first: maxWidth, rest: maxWidth };
  const wrapped = wrapPptxRuns([{ text, fontSize, bold, color: "#0f172a" }], widths, fontSize);
  return wrapped.map((entry) => entry.runs.map((r) => r.text).join(""));
}
