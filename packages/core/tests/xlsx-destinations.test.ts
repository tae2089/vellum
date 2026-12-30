import { expect, it } from "vitest";
import { resolveWorkbookHyperlinkTargets } from "../src/adapters/xlsx/xlsx-links.js";
import type { XlsxCell, XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";

it("resolves local names before workbook names and ignores unsupported targets", () => {
  const locations = ["item", "range", "Hidden!A4", "'O''Neil'!$B$3", "SUM(A1)"];
  function sheet(name: string): XlsxSheet {
    const cells = new Map<string, XlsxCell>();
    for (const [row, hyperlinkLocation] of locations.entries())
      cells.set(`${row}:0`, {
        row,
        col: 0,
        ref: `A${row + 1}`,
        rawType: "str",
        value: "Go",
        hyperlinkLocation,
      });
    return { name, rows: 5, cols: 2, cells, merges: [], colWidths: new Map() };
  }
  const first = sheet("Start"),
    second = sheet("O'Neil");
  resolveWorkbookHyperlinkTargets(
    [first, second],
    `<workbook><sheets><sheet name="Hidden" state="hidden"/><sheet name="Start"/><sheet name="O'Neil"/></sheets>
 <definedNames><definedName name="Item">Start!A2</definedName>
 <definedName name="Item" localSheetId="1">'O''Neil'!B4</definedName>
 <definedName name="Range">$A$5:$B$5</definedName></definedNames></workbook>`,
  );
  expect(first.cells.get("0:0")).toMatchObject({
    hyperlinkSheetIndex: 1,
    hyperlinkCell: { row: 3, col: 1 },
  });
  expect(second.cells.get("0:0")).toMatchObject({
    hyperlinkSheetIndex: 0,
    hyperlinkCell: { row: 1, col: 0 },
  });
  expect(first.cells.get("1:0")).toMatchObject({
    hyperlinkSheetIndex: 0,
    hyperlinkCell: { row: 4, col: 0 },
  });
  expect(first.cells.get("2:0")?.hyperlinkSheetIndex).toBeUndefined();
  expect(first.cells.get("3:0")).toMatchObject({
    hyperlinkSheetIndex: 1,
    hyperlinkCell: { row: 2, col: 1 },
  });
  expect(first.cells.get("4:0")?.hyperlinkSheetIndex).toBeUndefined();
});

it.each([
  ["Target!$XFD$1048576", { row: 1_048_575, col: 16_383 }],
  ["Target!$XFC$1048575:$XFD$1048576", { row: 1_048_574, col: 16_382 }],
  ["Target!XFE1", undefined],
  ["Target!XFD1048577", undefined],
  ["Target!$A$1:$XFE$1", undefined],
  ["Target!A1:XFD1048577", undefined],
])("checks worksheet bounds for internal hyperlink %s #4166", (hyperlinkLocation, expected) => {
  const cell: XlsxCell = {
    row: 0,
    col: 0,
    ref: "A1",
    rawType: "str",
    value: "Go",
    hyperlinkLocation,
  };
  const base = { rows: 1, cols: 1, merges: [], colWidths: new Map() };
  resolveWorkbookHyperlinkTargets([
    { ...base, name: "Source", cells: new Map([["0:0", cell]]) },
    { ...base, name: "Target", cells: new Map() },
  ]);
  expect(cell.hyperlinkCell).toEqual(expected);
  expect(cell.hyperlinkSheetIndex).toBe(expected ? 1 : undefined);
});
