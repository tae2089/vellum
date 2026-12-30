import { describe, expect, it } from "vitest";
import { XlsxDocumentAdapter } from "../../src/adapters/xlsx/xlsx-adapter.js";
import { parseXlsxPrintSettings } from "../../src/adapters/xlsx/xlsx-print-settings.js";
import type { XlsxSheet } from "../../src/adapters/xlsx/xlsx-types.js";
import { documentWarnings } from "../../src/document-warnings.js";
import { fixtureWorkbookBytes, visibleCanvas } from "../xlsx-workbook-fixture.js";

const name = (reference: string) =>
  `<definedName name="_xlnm.Print_Area" localSheetId="0">${reference}</definedName>`;
const reference = "S!$A$1:$B$2,S!$D$8:$E$9";
const rows = Array.from({ length: 9 }, (_, row) =>
  Array.from("ABCDE", (col) => `${col}${row + 1}x`),
);
const fixture = (ref: string) => ({
  bytes: fixtureWorkbookBytes([{ name: "S", rows }], name(ref)),
  fileName: "print-areas.xlsx",
  mimeType: "",
});

describe("XLSX disconnected print areas #4256", () => {
  it("retains each row and column range in the TypeScript reader", () => {
    const sheet = { name: "S", rows: 9, cols: 5 } as XlsxSheet;
    const warnings: string[] = [];
    const workbook = `<workbook><sheets><sheet name="S"/></sheets><definedNames>${name(reference)}</definedNames></workbook>`;
    parseXlsxPrintSettings(workbook, "<worksheet/>", sheet, warnings);
    expect(sheet.printSettings).toEqual({
      areas: [
        { rows: [0, 1], cols: [0, 1] },
        { rows: [7, 8], cols: [3, 4] },
      ],
    });
    expect(warnings).toEqual([]);
  });

  it("retains all valid rectangles and the workbook titles while warning once", () => {
    const sheet = { name: "Q1, O'Brien" } as XlsxSheet;
    const warnings: string[] = [];
    const workbook = `<workbook><sheets><sheet name="Q1, O'Brien"/></sheets><definedNames>
      <definedName name="_xlnm.Print_Area" localSheetId="0">'Q1, O''Brien'!$D$8:$E$9,'Q1, O''Brien'!$XFE$1:$XFF$2,'Q1, O''Brien'!$D$12:$E$13,'Q1, O''Brien'!$A$0:$B$2</definedName>
      <definedName name="_xlnm.Print_Titles">'Q1, O''Brien'!$1:$2,'Q1, O''Brien'!$A:$B</definedName>
      </definedNames></workbook>`;
    parseXlsxPrintSettings(workbook, "<worksheet/>", sheet, warnings);
    expect(sheet.printSettings).toEqual({
      areas: [
        { rows: [7, 8], cols: [3, 4] },
        { rows: [11, 12], cols: [3, 4] },
      ],
      titleRows: [0, 1],
      titleCols: [0, 1],
    });
    expect(warnings).toEqual([documentWarnings.xlsxPrintArea]);
  });

  it.each([
    [
      reference,
      [
        ["A1x", "B1x", "A2x", "B2x"],
        ["D8x", "E8x", "D9x", "E9x"],
      ],
    ],
    [
      "S!$D$1:$E$2,S!$A$1:$B$2",
      [
        ["D1x", "E1x", "D2x", "E2x"],
        ["A1x", "B1x", "A2x", "B2x"],
      ],
    ],
  ])("plans separate screen and paper pages in defined area order (%s)", async (ref, expected) => {
    const adapter = new XlsxDocumentAdapter();
    const info = await adapter.load(fixture(ref), {});
    expect(info.pageCount).toBe(2);
    expect(info.printPages?.map((page) => page.sourcePageIndex)).toEqual([0, 1]);
    for (const [pageIndex, expectedCells] of expected.entries()) {
      const { spans } = await adapter.getPageText(pageIndex);
      expect(spans.map((span) => span.text)).toEqual(expectedCells);
      const { canvas, seen } = visibleCanvas();
      await adapter.renderPage(pageIndex, canvas, {
        scale: 1,
        devicePixelRatio: 1,
        print: { printPageIndex: pageIndex },
      });
      const printed = seen
        .filter((op) => op.kind === "text")
        .sort((a, b) => a.y - b.y || a.x - b.x);
      expect(printed.map((op) => op.text)).toEqual(expectedCells);
    }
  });

  it("warns about an unavailable rectangle and retains the measurable one", async () => {
    const adapter = new XlsxDocumentAdapter();
    const info = await adapter.load(fixture("S!$D$20:$E$21,S!$A$1:$B$2"), {});
    expect(info.pageCount).toBe(1);
    expect(info.printPages).toHaveLength(1);
    expect(info.warnings).toContain(documentWarnings.xlsxPrintAreaOmitted);
    expect((await adapter.getPageText(0)).spans.map((span) => span.text)).toEqual([
      "A1x",
      "B1x",
      "A2x",
      "B2x",
    ]);
  });

  it("counts every area against the existing document page limit", async () => {
    const adapter = new XlsxDocumentAdapter(undefined, { maxTotalPages: 1 });
    await expect(adapter.load(fixture(reference), {})).rejects.toThrow(/page count exceeds limit/i);
  });
});
