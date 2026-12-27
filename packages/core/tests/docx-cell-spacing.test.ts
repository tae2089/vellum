import { expect, test } from "vitest";
import { parseCellMargins, parseCellSpacing } from "../src/adapters/docx/docx-cell-spacing.js";

test("DOCX cell overrides inherit missing sides and honor explicit zero #2416", () => {
  const base = parseCellMargins(
    '<w:tblCellMar><w:top w:w="200"/><w:bottom w:w="200"/><w:start w:w="400"/><w:end w:w="400"/></w:tblCellMar>',
    "w:tblCellMar",
  );
  expect(base).toEqual({ top: 10, bottom: 10, left: 20, right: 20 });
  const custom = parseCellMargins(
    '<w:tcMar><w:top w:w="300"/><w:left w:w="600"/><w:right w:w="0"/></w:tcMar>',
    "w:tcMar",
    base,
  );
  expect(custom).toEqual({ top: 15, bottom: 10, left: 30, right: 0 });
  expect(parseCellSpacing('<w:tblCellSpacing w:w="100" w:type="dxa"/>')).toBe(5);
  expect(parseCellSpacing('<w:tblCellSpacing w:w="-100" w:type="dxa"/>')).toBeUndefined();
});
