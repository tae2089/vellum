import type { Locator } from "@playwright/test";
import { ink, para, run } from "./fixture";

const MARGIN = 72;

/** Numbered paragraphs whose markers sit left of a 72 pt text margin. */
export const numbered = (type: string, count: number, startAt?: number) =>
  Array.from({ length: count }, () =>
    para(
      run("text"),
      `<a:pPr marL="${MARGIN * 12700}" indent="-${MARGIN * 12700}"><a:buAutoNum type="${type}"${startAt === undefined ? "" : ` startAt="${startAt}"`}/></a:pPr>`,
    ),
  ).join("");

/** Ink of the marker on `row` (27 pt lines) of a 20 pt text box at (x, y). */
export const marker = (canvas: Locator, x: number, y: number, row: number) =>
  ink(canvas, [x + 7.2, y + 3.6 + row * 27, MARGIN - 2, 24]);
