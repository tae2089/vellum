import { expect, test } from "vitest";
import {
  parseRawTableBorders,
  pushCellBordersPdf,
} from "../src/adapters/docx/docx-table-borders.js";

test("DOCX diagonal borders use PDF coordinates and omit nil sides #2419", () => {
  const borders = parseRawTableBorders('<w:tl2br w:val="single" w:sz="8"/><w:tr2bl w:val="nil"/>');
  const cmds: string[] = [];
  pushCellBordersPdf(
    cmds,
    { x: 10, y: 20, width: 100, height: 50, lines: [], borders },
    800,
    () => [1, 0, 0],
  );
  expect(cmds).toHaveLength(1);
  expect(cmds[0]).toContain("10.00 780.00 m 110.00 730.00 l");
});
