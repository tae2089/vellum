import type { DocxLayoutPage } from "./docx-layout-types.js";
import type { DocxPageSetup } from "./docx-types.js";

// Number laid-out body lines before notes are appended. Table lines live in cells.
export function assignLineNumbers(pages: DocxLayoutPage[], fallback: DocxPageSetup) {
  let next: number | undefined;
  for (const page of pages) {
    const setup = page.pageSetup ?? fallback;
    const config = setup.lineNumbering;
    if (!config) {
      next = undefined;
      continue;
    }
    if (
      next === undefined ||
      config.restart === "newPage" ||
      (config.restart === "newSection" && page.sectionPageNumber === 1)
    )
      next = config.start;
    for (const line of page.lines) {
      if (line.unnumbered) continue;
      if (next % config.countBy === 0) line.lineNumber = next;
      next++;
    }
  }
}

export function drawLineNumbers(
  ctx: CanvasRenderingContext2D,
  page: DocxLayoutPage,
  fallback: DocxPageSetup,
) {
  const setup = page.pageSetup ?? fallback;
  if (!setup.lineNumbering) return;
  ctx.save();
  ctx.fillStyle = "#475569";
  ctx.textAlign = "right";
  ctx.font = "9px sans-serif";
  ctx.textBaseline = "middle";
  for (const line of page.lines) {
    const column = line.columnX ?? setup.marginLeft;
    const x = Math.max(0, column - setup.lineNumbering.distance);
    if (line.lineNumber !== undefined)
      ctx.fillText(String(line.lineNumber), x, line.y + line.height / 2);
  }
  ctx.restore();
}
