import { describe, expect, it } from "vitest";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import type { RenderOptions } from "../src/types.js";
import { type FixtureSheet, fixtureWorkbookBytes, visibleCanvas } from "./xlsx-workbook-fixture.js";

const LETTERS = ["A", "B", "C", "D"];
const grid = (rows: number, cols: number) =>
  Array.from({ length: rows }, (_, r) => LETTERS.slice(0, cols).map((l) => `${l}${r + 1}x`));
const printArea = (ref: string) =>
  `<definedName name="_xlnm.Print_Area" localSheetId="0">${ref}</definedName>`;
const printTitles = (ref: string) =>
  `<definedName name="_xlnm.Print_Titles" localSheetId="0">${ref}</definedName>`;
const rowBreak = (id: number) => `<rowBreaks><brk id="${id}" max="16383" man="1"/></rowBreaks>`;
const colBreak = (id: number) => `<colBreaks><brk id="${id}" max="1048575" man="1"/></colBreaks>`;

async function open(sheet: Partial<FixtureSheet>, names = "", before: FixtureSheet[] = []) {
  const adapter = new XlsxDocumentAdapter();
  const bytes = fixtureWorkbookBytes([...before, { name: "Data", ...sheet }], names);
  await adapter.load({ bytes, fileName: "print.xlsx", mimeType: "" }, {});
  const draw = async (page: number, options: Partial<RenderOptions> = {}) => {
    const { canvas, seen } = visibleCanvas();
    await adapter.renderPage(page, canvas, { scale: 1, devicePixelRatio: 1, ...options });
    // Reading order, so the tests do not depend on the order of painting.
    const text = seen.filter((op) => op.kind === "text").sort((a, b) => a.y - b.y || a.x - b.x);
    return { canvas, seen, text, words: text.map((op) => op.text) };
  };
  return {
    adapter,
    screen: (page: number) => draw(page),
    print: (page: number, options: Partial<RenderOptions> = {}) =>
      draw(page, { print: {}, ...options }),
  };
}

const cellsOf = (words: string[]) => words.filter((w) => w.endsWith("x"));

describe("printed XLSX headings, gridlines and title band (#2472)", () => {
  const GRID = "#e2e8f0";

  it("prints only the cells when the file asks for nothing else", async () => {
    const { print, screen } = await open({ rows: grid(2, 2) });
    const printed = await print(0);
    expect(printed.words).toEqual(["A1x", "B1x", "A2x", "B2x"]);
    expect(printed.seen.some((op) => op.kind === "line" && op.color === GRID)).toBe(false);
    expect(Math.min(...printed.text.map((op) => op.y))).toBeLessThan(26);

    const shown = await screen(0);
    expect(shown.words).toEqual(["Data", "A", "B", "1", "A1x", "B1x", "2", "A2x", "B2x"]);
    expect(shown.seen.some((op) => op.kind === "line" && op.color === GRID)).toBe(true);
  });

  it("prints headings and gridlines when print options ask for them", async () => {
    const { print } = await open({
      rows: grid(2, 2),
      tail: '<printOptions headings="1" gridLines="1"/>',
    });
    const printed = await print(0);
    expect(printed.words.sort()).toEqual(["1", "2", "A", "A1x", "A2x", "B", "B1x", "B2x"]);
    expect(printed.seen.some((op) => op.kind === "line" && op.color === GRID)).toBe(true);
  });

  it("does not take the options of a saved custom view for those of the sheet", async () => {
    const { print } = await open({
      rows: grid(1, 1),
      tail: '<customSheetViews><customSheetView guid="{0}"><printOptions headings="1"/></customSheetView></customSheetViews>',
    });
    expect((await print(0)).words).toEqual(["A1x"]);
  });

  it("reports where the on-screen page lies on the printed page", async () => {
    const { print, adapter } = await open({ rows: grid(3, 3) });
    const text = await adapter.getPageText(0);
    const span = text.spans.find((s) => s.text === "B2x")?.rect;
    if (!span) throw new Error("no span");
    for (const rotation of [0, 90, 180, 270] as const) {
      let area = { x: 0, y: 0, width: 0, height: 0 };
      const { text: words } = await print(0, {
        rotation,
        scale: 2,
        print: {
          onPageArea: (a) => {
            area = a;
          },
        },
      });
      const op = words.find((w) => w.text === "B2x");
      const inside = (x: number, y: number) => {
        // Undo the page rotation to compare with the unrotated span.
        if (rotation === 90) return [y, 1 - x];
        if (rotation === 180) return [1 - x, 1 - y];
        if (rotation === 270) return [1 - y, x];
        return [x, y];
      };
      const [u = -1, v = -1] = inside(
        ((op?.x ?? 0) - area.x) / area.width,
        ((op?.y ?? 0) - area.y) / area.height,
      );
      expect(u).toBeGreaterThan(span.left);
      expect(u).toBeLessThan(span.left + span.width);
      expect(v).toBeGreaterThan(span.top);
      expect(v).toBeLessThan(span.top + span.height);
    }
  });
});

describe("printed XLSX print area columns (#2470)", () => {
  it("prints only the columns of the print area", async () => {
    const { print, screen } = await open({ rows: grid(12, 3) }, printArea("Data!$A$5:$B$12"));
    const printed = cellsOf((await print(0)).words);
    expect(printed[0]).toBe("A5x");
    expect(printed.at(-1)).toBe("B12x");
    expect(printed.some((w) => w.startsWith("C"))).toBe(false);
    expect(cellsOf((await screen(0)).words)).toContain("C5x");
  });

  it("starts the paper at the first column of the area, in both reading directions", async () => {
    const plain = await (await open({ rows: grid(2, 4) })).print(0);
    const area = await (await open({ rows: grid(2, 4) }, printArea("Data!$C$1:$D$2"))).print(0);
    expect(area.words).toEqual(["C1x", "D1x", "C2x", "D2x"]);
    expect(area.text[0]?.x).toBe(plain.text[0]?.x);

    const cols = '<sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews>';
    const rtl = await (await open({ rows: grid(2, 4), cols })).print(0);
    const rtlArea = await (
      await open({ rows: grid(2, 4), cols }, printArea("Data!$C$1:$D$2"))
    ).print(0);
    const x = (drawn: typeof rtl, word: string) => drawn.text.find((op) => op.text === word)?.x;
    expect(x(rtlArea, "C1x")).toBeGreaterThan(400);
    expect(x(rtlArea, "C1x")).toBe(x(rtl, "A1x"));
  });

  it("reads whole columns, whole rows and quoted sheet names", async () => {
    const all = { rows: grid(3, 3) };
    const columns = await open(all, printArea("Data!$B:$C"));
    expect((await columns.print(0)).words).toEqual(["B1x", "C1x", "B2x", "C2x", "B3x", "C3x"]);
    const rows = await open(all, printArea("Data!$2:$2"));
    expect((await rows.print(0)).words).toEqual(["A2x", "B2x", "C2x"]);
    const quoted = await open({ ...all, name: "Q1, a!b" }, printArea("'Q1, a!b'!$A$1:$A$1"));
    expect((await quoted.print(0)).words).toEqual(["A1x"]);
  });

  it("uses the print area of the right sheet when an earlier sheet is hidden", async () => {
    const names =
      '<definedName name="_xlnm.Print_Area" localSheetId="0">Gone!$A$1:$A$1</definedName>' +
      '<definedName name="_xlnm.Print_Area" localSheetId="1">Data!$B$1:$B$2</definedName>';
    const { print } = await open({ rows: grid(2, 3) }, names, [
      { name: "Gone", rows: [[1]], state: "hidden" },
    ]);
    expect((await print(0)).words).toEqual(["B1x", "B2x"]);
  });
});

describe("printed XLSX title rows and columns (#2471)", () => {
  it("repeats the title rows on later pages and not on screen", async () => {
    const { print, screen } = await open(
      { rows: grid(60, 2), tail: rowBreak(20) },
      printTitles("Data!$1:$1"),
    );
    expect(cellsOf((await print(0)).words).slice(0, 4)).toEqual(["A1x", "B1x", "A2x", "B2x"]);
    expect(cellsOf((await print(0)).words).filter((w) => w === "A1x")).toHaveLength(1);
    const second = await print(1);
    expect(second.words.slice(0, 4)).toEqual(["A1x", "B1x", "A21x", "B21x"]);
    const y = (word: string) => second.text.find((op) => op.text === word)?.y ?? -1;
    expect(y("A21x") - y("A1x")).toBe(y("A22x") - y("A21x"));
    expect((await screen(1)).words).not.toContain("A1x");
  });

  it("repeats title columns together with title rows after a column break", async () => {
    const { print } = await open(
      { rows: grid(4, 4), tail: `${rowBreak(2)}${colBreak(2)}` },
      printTitles("Data!$A:$A,Data!$1:$1"),
    );
    // Pages go down first: A-B top, A-B bottom, C-D top, C-D bottom.
    expect((await print(2)).words.sort()).toEqual(["A1x", "A2x", "C1x", "C2x", "D1x", "D2x"]);
    expect((await print(3)).words.sort()).toEqual(
      ["A1x", "C1x", "D1x", "A3x", "A4x", "C3x", "C4x", "D3x", "D4x"].sort(),
    );
  });

  it("repeats title rows that lie above the print area", async () => {
    const { print } = await open(
      { rows: grid(12, 3) },
      printArea("Data!$A$5:$B$6") + printTitles("Data!$1:$2"),
    );
    expect((await print(0)).words).toEqual([
      "A1x",
      "B1x",
      "A2x",
      "B2x",
      "A5x",
      "B5x",
      "A6x",
      "B6x",
    ]);
  });
});
