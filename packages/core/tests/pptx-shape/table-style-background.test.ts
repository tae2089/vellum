import { expect, it } from "vitest";
import { parseGraphicTable } from "../../src/adapters/pptx/pptx-helpers.js";
import { readPptxTableStyleCatalog } from "../../src/adapters/pptx/pptx-shape/custom-table-style.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

const id = "{12345678-1234-1234-1234-123456789ABC}";
const fill = (color: string) => `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`;
const background = `<a:tblBg><a:fill>${fill("11AA66")}</a:fill></a:tblBg>`;
const format = `<a:wholeTbl><a:tcStyle><a:fill>${fill("0000FF")}</a:fill></a:tcStyle></a:wholeTbl>`;
const parse = (props: string, catalogXml = "") =>
  parseGraphicTable(
    `<a:tbl><a:tblPr>${props}</a:tblPr><a:tr><a:tc><a:tcPr><a:noFill/></a:tcPr></a:tc><a:tc/></a:tr></a:tbl>`,
    { x: 0, y: 0, width: 200, height: 100 },
    parseThemeColors(""),
    undefined,
    readPptxTableStyleCatalog(catalogXml),
  );

it("#2691 reads only the inline or catalog style's tblBg as a whole-table fill", () => {
  const inline = `<a:tableStyle>${format}${background}</a:tableStyle>`;
  const catalog = `<a:tblStyle styleId="${id}">${format}${background}</a:tblStyle>`;
  for (const table of [parse(inline), parse(`<a:tableStyleId>${id}</a:tableStyleId>`, catalog)]) {
    expect(table).toMatchObject({
      backgroundColor: "#11aa66",
      cells: [[{ noFill: true }, { fillColor: "#0000ff" }]],
    });
  }
  expect(parse(`<a:tableStyle>${format}</a:tableStyle>`)?.backgroundColor).toBeUndefined();
});

it("#2691 direct fill takes precedence, and explicit noFill stops inheritance", () => {
  const inline = `<a:tableStyle>${background}</a:tableStyle>`;
  expect(parse(inline + fill("CC0033"))?.backgroundColor).toBe("#cc0033");
  expect(parse(`${inline}<a:noFill/>`)?.backgroundColor).toBeUndefined();
  expect(
    parse(`<a:tableStyle>${format}<a:tblBg><a:fill><a:noFill/></a:fill></a:tblBg></a:tableStyle>`)
      ?.backgroundColor,
  ).toBeUndefined();
});
