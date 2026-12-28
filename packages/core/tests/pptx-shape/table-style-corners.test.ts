import { expect, it } from "vitest";
import { parseGraphicTable } from "../../src/adapters/pptx/pptx-helpers.js";

const fill = (color: string) => `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`;
const region = (tag: string, color: string, border = "") =>
  `<a:${tag}><a:tcStyle><a:fill>${fill(color)}</a:fill>${border}</a:tcStyle></a:${tag}>`;
const style = [
  region("firstRow", "11AA66"),
  region(
    "nwCell",
    "EE0022",
    `<a:tcBdr><a:right><a:ln w="25400">${fill("552299")}</a:ln></a:right></a:tcBdr>`,
  ),
  region("neCell", "FF9900"),
  region("swCell", "2299EE"),
  region("seCell", "8855AA"),
].join("");
const parse = (flags: string, first = "<a:tc/>") =>
  parseGraphicTable(
    `<a:tbl><a:tblPr ${flags}><a:tableStyle>${style}</a:tableStyle></a:tblPr><a:tr>${first}<a:tc/><a:tc/></a:tr><a:tr><a:tc/><a:tc/><a:tc/></a:tr></a:tbl>`,
    { x: 0, y: 0, width: 180, height: 60 },
  );

it("#3377 applies corner styles last, including the corner cell's internal edge", () => {
  const cells = parse('firstRow="1" lastRow="1" firstCol="1" lastCol="1"')?.cells;
  expect(cells?.map((r) => r.map((c) => c.fillColor))).toEqual([
    ["#ee0022", "#11aa66", "#ff9900"],
    ["#2299ee", undefined, "#8855aa"],
  ]);
  expect(cells?.[0]?.[0]?.borders?.right).toEqual({ color: "#552299", width: 2 });
});

it("#3377 requires both relevant flags and does not override a direct cell fill", () => {
  expect(parse('firstRow="1"')?.cells?.[0]?.map((c) => c.fillColor)).toEqual([
    "#11aa66",
    "#11aa66",
    "#11aa66",
  ]);
  const direct = `<a:tc><a:tcPr>${fill("111111")}</a:tcPr></a:tc>`;
  expect(parse('firstRow="1" firstCol="1"', direct)?.cells?.[0]?.[0]?.fillColor).toBe("#111111");
});
