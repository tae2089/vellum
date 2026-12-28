import { describe, expect, it } from "vitest";
import { block, fill, lay, linesOf, p, spread, table, topOf } from "./fixture.js";

const height = (twips: number, rule = "") =>
  `<w:trHeight w:val="${twips}"${rule ? ` w:hRule="${rule}"` : ""}/>`;
const borders = (size: number) =>
  `<w:tblBorders>${["top", "left", "bottom", "right", "insideH"]
    .map((side) => `<w:${side} w:val="single" w:sz="${size}" w:space="0" w:color="000000"/>`)
    .join("")}</w:tblBorders>`;
const margins = (top: number, bottom: number) =>
  `<w:tblCellMar><w:top w:w="${top}" w:type="dxa"/><w:bottom w:w="${bottom}" w:type="dxa"/></w:tblCellMar>`;

const steps = async (rows: Array<[string, string?]>, tblPr = "") => {
  const [page] = (await lay(p("start") + table(rows, tblPr) + p("end"))).pages;
  const tops = (page?.cells ?? []).map((cell) => cell.y);
  return { tops, end: topOf(page, "end"), first: topOf(page, "start") + 12.65 };
};

describe("#3722 table rows are as tall as Word draws them", () => {
  it.each([
    ["no lines", 0, 12.65],
    ["half a point", 4, 13.15],
    ["three points", 24, 15.65],
  ])("adds the lines round a row: %s", async (_, size, step) => {
    const { tops } = await steps([[p("a")], [p("b")], [p("c")]], size ? borders(size) : "");
    expect((tops[2] ?? 0) - (tops[1] ?? 0)).toBeCloseTo(step, 1);
  });

  it("adds the cell margins to a least height, and only the top one to an exact height", async () => {
    const step = async (rule: string) => {
      const row: [string, string] = [p("x"), height(600, rule)];
      const { tops } = await steps([row, row, row], margins(100, 100));
      return (tops[2] ?? 0) - (tops[1] ?? 0);
    };
    expect(await step("")).toBeCloseTo(40, 1);
    expect(await step("exact")).toBeCloseTo(35, 1);
  });

  it("does not count an empty last paragraph with hideMark", async () => {
    const cell = (tcPr: string) =>
      table([[p("text") + p("")]]).replace("</w:tcPr>", `${tcPr}</w:tcPr>`) + p("end");
    const end = async (tcPr: string) => topOf((await lay(cell(tcPr))).pages[0], "end");
    expect((await end("")) - (await end("<w:hideMark/>"))).toBeGreaterThan(11);
  });

  it("keeps a width past the margin, but not one past the edge of the paper", async () => {
    const width = async (twips: number) =>
      (await lay(table([[p("x")]], "", twips))).pages[0]?.cells[0]?.width ?? 0;
    expect(await width(10000)).toBe(500);
    expect(await width(20000)).toBeLessThan(460);
  });

  it("takes the line spacing of the table style", async () => {
    const styles =
      '<w:style w:type="table" w:styleId="T"><w:pPr><w:spacing w:after="0" w:line="480" w:lineRule="auto"/></w:pPr></w:style>';
    const plain = "<w:p><w:r><w:t>x</w:t></w:r></w:p>";
    const line = async (tblPr: string) =>
      linesOf((await lay(table([[plain]], tblPr), { styles })).pages[0])[0]?.height ?? 0;
    expect(await line('<w:tblStyle w:val="T"/>')).toBeGreaterThan(1.8 * (await line("")));
  });
});

describe("#3722 table rows break where Word breaks them", () => {
  const first = async (body: string) => spread((await lay(body)).pages, "r");

  it("fills the page with the first lines of a row", async () => {
    expect(await first(fill("f", 51) + table([[fill("r", 10)]]))).toEqual([4, 6]);
    expect(await first(fill("f", 54) + table([[fill("r", 10)]]))).toEqual([1, 9]);
  });

  it("moves a row that must not break, or whose least height has no room", async () => {
    expect(await first(fill("f", 51) + table([[fill("r", 10), "<w:cantSplit/>"]]))).toEqual([
      0, 10,
    ]);
    expect(await first(fill("f", 51) + table([[fill("r", 6), height(1200)]]))).toEqual([0, 6]);
  });

  it("keeps the least height for the part on the next page", async () => {
    const body = fill("f", 51) + table([[fill("r", 5), height(400)], [p("next")]]);
    const [, page] = (await lay(body)).pages;
    expect(topOf(page, "next") - topOf(page, "r4")).toBeCloseTo(20, 0);
  });

  it("keeps two lines of a paragraph together inside a cell", async () => {
    expect(await first(fill("f", 53) + table([[block("r", 3)]]))).toEqual([0, 3]);
    expect(await first(fill("f", 52) + table([[block("r", 4)]]))).toEqual([2, 2]);
  });

  it("keeps a heading with the first lines of the row below it, not with all of it", async () => {
    const heading = p("head", "<w:keepNext/>");
    const pages = async (lines: number) =>
      (await lay(fill("f", lines) + heading + table([[fill("r", 10)]]))).pages;
    expect(spread(await pages(51), "head")).toEqual([1, 0]);
    expect(spread(await pages(51), "r")).toEqual([3, 7]);
    expect(spread(await pages(54), "head")).toEqual([0, 1]);
  });
});
