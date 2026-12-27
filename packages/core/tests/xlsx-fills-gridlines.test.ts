import { afterEach, describe, expect, it, vi } from "vitest";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";
import type { XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";
import { drawCells } from "./helpers/xlsx-drawing.js";
import { buildXlsx } from "./helpers/xlsx-package.js";

const STYLES = `<styleSheet><fonts><font/></fonts>
  <fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill></fills>
  <borders><border/></borders><cellXfs><xf/><xf fillId="2"/></cellXfs></styleSheet>`;

async function openSheet(inner: string, stylesXml = STYLES): Promise<XlsxSheet> {
  const sheetXml = `<worksheet>${inner}</worksheet>`;
  const wb = await parseXlsxArchive(buildXlsx({ sheetXml, stylesXml }), "fills.xlsx");
  const sheet = wb.sheets[0];
  if (!sheet) throw new Error("missing sheet");
  return sheet;
}

describe("XLSX row and column fills", () => {
  it("#2782: a cell stored in the file keeps its own look instead of the row or column fill", async () => {
    const sheet = await openSheet(`<cols><col min="2" max="2" width="10" style="1"/></cols>
      <sheetData>
        <row r="1"><c r="B1" s="0"><v>1</v></c></row>
        <row r="2" s="1" customFormat="1"><c r="A2"><v>2</v></c><c r="C2" s="1"/></row>
        <row r="3"><c r="A3"><v>3</v></c></row>
      </sheetData>`);
    const { fillsAt } = drawCells(sheet);
    expect(fillsAt(0, 1)).toEqual([]);
    expect(fillsAt(1, 0)).toEqual([]);
    expect(fillsAt(1, 1)).toEqual(["#ffff00"]);
    expect(fillsAt(1, 2)).toEqual(["#ffff00"]);
    expect(fillsAt(2, 1)).toEqual(["#ffff00"]);
  });

  it("#2782: a note on an otherwise empty cell does not remove the column fill", async () => {
    const bytes = buildXlsx({
      sheetXml: `<worksheet><cols><col min="2" max="2" width="10" style="1"/></cols>
        <sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`,
      stylesXml: STYLES,
      extra: [
        {
          name: "xl/worksheets/_rels/sheet1.xml.rels",
          content: `<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments1.xml"/></Relationships>`,
        },
        {
          name: "xl/comments1.xml",
          content: `<comments><authors><author>A</author></authors><commentList><comment ref="B1" authorId="0"><text><t>note</t></text></comment></commentList></comments>`,
        },
      ],
    });
    const sheet = (await parseXlsxArchive(bytes, "note.xlsx")).sheets[0];
    if (!sheet) throw new Error("missing sheet");
    expect(sheet.cells.get("0:1")?.comment?.text).toBe("note");
    expect(drawCells(sheet).fillsAt(0, 1)).toEqual(["#ffff00"]);
  });
});

describe("XLSX gridline colour", () => {
  const cells = `<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>`;
  const gridColors = async (view: string, stylesXml?: string) => {
    const sheet = await openSheet(`<sheetViews>${view}</sheetViews>${cells}`, stylesXml);
    const strokes = drawCells(sheet).rects.filter((r) => r.op === "strokeRect");
    return [...new Set(strokes.map((r) => r.style))];
  };

  it("#2785: draws gridlines in the sheet view's indexed colour", async () => {
    expect(await gridColors(`<sheetView defaultGridColor="0" colorId="10"/>`)).toEqual(["#ff0000"]);
  });

  it("#2785: colorId only applies when the default grid colour is turned off", async () => {
    const standard = await gridColors(`<sheetView workbookViewId="0"/>`);
    expect(await gridColors(`<sheetView colorId="10"/>`)).toEqual(standard);
    expect(await gridColors(`<sheetView defaultGridColor="0" colorId="64"/>`)).toEqual(standard);
  });
});

/** Stands in for the browser canvas and keeps the pixels painted on it. */
class TileCanvas {
  pixels: string[][];
  constructor(width: number, height: number) {
    this.pixels = Array.from({ length: height }, () => Array<string>(width).fill(""));
  }
  getContext() {
    const pixels = this.pixels;
    return {
      fillStyle: "",
      fillRect(x: number, y: number, w: number, h: number) {
        for (let r = y; r < y + h; r++)
          for (let c = x; c < x + w; c++) (pixels[r] as string[])[c] = this.fillStyle;
      },
    };
  }
}

describe("XLSX pattern fills", () => {
  afterEach(() => vi.unstubAllGlobals());

  const TYPES = [
    "gray0625 gray125 lightGray mediumGray darkGray",
    "darkHorizontal darkVertical darkDown darkUp darkGrid darkTrellis",
    "lightHorizontal lightVertical lightDown lightUp lightGrid lightTrellis",
  ].flatMap((line) => line.split(" "));

  async function drawPatterns(fills: string[]) {
    const stylesXml = `<styleSheet><fonts><font/></fonts>
      <fills><fill><patternFill patternType="none"/></fill>${fills.map((f) => `<fill>${f}</fill>`).join("")}</fills>
      <borders><border/></borders>
      <cellXfs><xf/>${fills.map((_, i) => `<xf fillId="${i + 1}"/>`).join("")}</cellXfs></styleSheet>`;
    const rows = fills.map((_, i) => `<row r="${i + 1}"><c r="A${i + 1}" s="${i + 1}"/></row>`);
    const sheet = await openSheet(`<sheetData>${rows.join("")}</sheetData>`, stylesXml);
    const { fillsAt } = drawCells(sheet);
    return fills.map((_, i) => fillsAt(i, 0).at(-1));
  }
  const tilePixels = (style: unknown) => (style as { tile: TileCanvas }).tile.pixels;

  it("#2804: draws each pattern type as its own two-colour pattern", async () => {
    vi.stubGlobal("OffscreenCanvas", TileCanvas);
    const drawn = await drawPatterns(
      TYPES.map(
        (t) =>
          `<patternFill patternType="${t}"><fgColor rgb="FFFF0000"/><bgColor rgb="FFFFFF00"/></patternFill>`,
      ),
    );
    const tiles = drawn.map(tilePixels);
    for (const tile of tiles)
      expect([...new Set(tile.flat())].sort()).toEqual(["#ff0000", "#ffff00"]);
    expect(new Set(tiles.map((tile) => JSON.stringify(tile))).size).toBe(TYPES.length);
  });

  it("#2804: a pattern without its own colours is black on white", async () => {
    vi.stubGlobal("OffscreenCanvas", TileCanvas);
    const drawn = await drawPatterns([
      `<patternFill patternType="lightGray"/>`,
      `<patternFill patternType="gray125"><fgColor auto="1"/><bgColor auto="1"/></patternFill>`,
    ]);
    for (const style of drawn)
      expect([...new Set(tilePixels(style).flat())].sort()).toEqual(["#000000", "#ffffff"]);
  });

  it("#2804: falls back to a blended colour where tiles cannot be painted", async () => {
    vi.stubGlobal("OffscreenCanvas", undefined);
    const [style] = await drawPatterns([
      `<patternFill patternType="mediumGray"><fgColor rgb="FF000000"/><bgColor rgb="FFFFFFFF"/></patternFill>`,
    ]);
    expect(style).toBe("#808080");
  });
});
