import type { DocxLineSpacing, DocxPageSetup } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks } from "../docx-xml.js";

type Gridded = DocxPageSetup & { linePitch?: number };

/** Keeps the line pitch of a `w:docGrid` with a line grid on the section (#2478). */
export function markDocGrid(
  sections: Array<{ pageSetup: DocxPageSetup; sectPrXml?: string }>,
): void {
  for (const section of sections) {
    const header = matchTagBlocks(section.sectPrXml ?? "", "w:docGrid")[0]?.header ?? "";
    const pitch = Number(getXmlAttr(header, "w:linePitch")) / 20;
    const type = getXmlAttr(header, "w:type");
    if (type && type !== "default" && pitch > 0) (section.pageSetup as Gridded).linePitch = pitch;
  }
}

/** Line heights here are estimated generously, so a line a little over one row still fits it. */
const ONE_ROW_TOLERANCE = 1.15;

/**
 * On a line grid a line takes a whole number of rows, times its line spacing: 1.5 lines are one
 * and a half rows. An exact line height ignores the grid.
 */
export function snapToGrid(
  height: number,
  setup: DocxPageSetup,
  spacing?: DocxLineSpacing,
): number {
  const pitch = (setup as Gridded).linePitch;
  if (!pitch || spacing?.rule === "exact") return height;
  const multiple = spacing?.rule === "auto" && spacing.line > 0 ? spacing.line / 240 : 1;
  const single = height / multiple;
  const rows = single <= pitch * ONE_ROW_TOLERANCE ? 1 : Math.ceil(single / pitch - 0.01);
  return rows * pitch * multiple;
}
