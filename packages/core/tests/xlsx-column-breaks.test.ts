import { describe, expect, it } from "vitest";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import { type FixtureSheet, fixtureWorkbookBytes, visibleCanvas } from "./xlsx-workbook-fixture.js";

const ROWS = Array.from({ length: 6 }, (_, r) =>
  ["A", "B", "C", "D"].map((letter) => `${letter}${r + 1}`),
);
const BREAKS =
  '<rowBreaks count="1" manualBreakCount="1"><brk id="3" max="16383" man="1"/></rowBreaks>' +
  '<colBreaks count="1" manualBreakCount="1"><brk id="2" max="1048575" man="1"/></colBreaks>';

async function open(sheet: Partial<FixtureSheet>, names = "", more: FixtureSheet[] = []) {
  const adapter = new XlsxDocumentAdapter();
  const bytes = fixtureWorkbookBytes([{ name: "Data", rows: ROWS, ...sheet }, ...more], names);
  const info = await adapter.load({ bytes, fileName: "breaks.xlsx", mimeType: "" }, {});
  const pages = [];
  for (let i = 0; i < info.pageCount; i++) pages.push(await adapter.getPageText(i));
  const cells = pages.map((p) => p.spans.filter((s) => s.cell).map((s) => s.text));
  return { adapter, info, pages, cells };
}

describe("XLSX manual column breaks (#2551)", () => {
  it("splits pages at column breaks, down first and then over", async () => {
    const { info, cells } = await open({ tail: BREAKS });
    expect(info.pageCount).toBe(4);
    expect(cells.map((page) => [page[0], page.at(-1)])).toEqual([
      ["A1", "B3"],
      ["A4", "B6"],
      ["C1", "D3"],
      ["C4", "D6"],
    ]);
  });

  it("goes over first and then down when the page setup asks for it", async () => {
    const { cells } = await open({ tail: `<pageSetup pageOrder="overThenDown"/>${BREAKS}` });
    expect(cells.map((page) => page[0])).toEqual(["A1", "C1", "A4", "C4"]);
  });

  it("places the columns after a break where the first column of a page goes", async () => {
    for (const cols of [
      "",
      '<sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews>',
    ]) {
      const { pages } = await open({ tail: BREAKS, cols });
      const at = (page: number, text: string) =>
        pages[page]?.spans.find((s) => s.text === text)?.rect;
      expect(at(2, "C1")?.left).toBeCloseTo(at(0, "A1")?.left ?? -1);
      expect(at(2, "D1")?.left).toBeCloseTo(at(0, "B1")?.left ?? -1);
    }
  });

  it("ignores automatic breaks and breaks outside the printed columns", async () => {
    const auto = '<colBreaks count="1"><brk id="2" max="1048575"/></colBreaks>';
    expect((await open({ tail: auto })).info.pageCount).toBe(1);
    const outside = '<colBreaks count="1"><brk id="4" man="1"/><brk id="900" man="1"/></colBreaks>';
    expect((await open({ tail: outside })).info.pageCount).toBe(1);
    const area =
      '<definedName name="_xlnm.Print_Area" localSheetId="0">Data!$A$1:$B$6</definedName>';
    const edge = '<colBreaks count="1"><brk id="2" man="1"/></colBreaks>';
    expect((await open({ tail: edge }, area)).info.pageCount).toBe(1);
  });

  it("sends a link to the page that shows its target column", async () => {
    const { adapter } = await open({ tail: BREAKS }, "", [
      {
        name: "Index",
        rows: [["go"]],
        tail: '<hyperlinks><hyperlink ref="A1" location="Data!D5"/></hyperlinks>',
      },
    ]);
    const links = await adapter.getPageLinks(4);
    expect(links[0]?.destPageIndex).toBe(3);
    expect(links[0]?.destRect?.left).toBeLessThan(1);
  });

  it("draws only the columns and headings of the page", async () => {
    const { adapter } = await open({ rows: [["A1", "B1", "C1", "D1"]], tail: BREAKS });
    const words = async (page: number) => {
      const { canvas, seen } = visibleCanvas();
      await adapter.renderPage(page, canvas, { scale: 1, devicePixelRatio: 1 });
      return seen.filter((op) => op.kind === "text").map((op) => op.text);
    };
    expect(await words(0)).toEqual(["Data", "A", "B", "1", "A1", "B1"]);
    expect(await words(1)).toEqual(["Data", "C", "D", "1", "C1", "D1"]);
  });
});
