import { expect, it } from "vitest";
import { parseGraphicTable } from "../../src/adapters/pptx/pptx-helpers.js";
import { readPptxTableStyleCatalog } from "../../src/adapters/pptx/pptx-shape/custom-table-style.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

const id = "{01234567-89AB-CDEF-0123-456789ABCDEF}";
const gradient =
  '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="EE3355"/></a:gs><a:gs pos="100000"><a:srgbClr val="1144BB"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>';
const background = `<a:tblBg><a:fill>${gradient}</a:fill></a:tblBg>`;
const cells = "<a:tr><a:tc><a:tcPr><a:noFill/></a:tcPr></a:tc><a:tc/></a:tr>";
const parse = (properties: string) =>
  parseGraphicTable(
    `<a:tbl><a:tblPr>${properties}</a:tblPr>${cells}</a:tbl>`,
    { x: 0, y: 0, width: 200, height: 50 },
    parseThemeColors(""),
    undefined,
    readPptxTableStyleCatalog(`<a:tblStyle styleId="${id}">${background}</a:tblStyle>`),
  );

it("#3375 reads one background gradient for the whole table without giving cells their own gradient", () => {
  for (const props of [
    gradient,
    `<a:tableStyle>${background}</a:tableStyle>`,
    `<a:tableStyleId>${id}</a:tableStyleId>`,
  ]) {
    const table = parse(props);
    expect(table?.backgroundGradient).toMatchObject({
      angleDeg: 0,
      stops: [
        { pos: 0, color: "#ee3355" },
        { pos: 1, color: "#1144bb" },
      ],
    });
    expect(table?.cells?.[0]?.[0]?.noFill).toBe(true);
    expect(table?.cells?.[0]?.[1]?.fillGradient).toBeUndefined();
  }
});

it("#3375 does not read a cell gradient, or a table gradient overridden by direct solid or noFill", () => {
  const style = `<a:tableStyle>${background}</a:tableStyle>`;
  const direct = parse(`<a:solidFill><a:srgbClr val="112233"/></a:solidFill>${style}`);
  expect(direct?.backgroundColor).toBe("#112233");
  expect(direct?.backgroundGradient).toBeUndefined();
  expect(parse(`<a:noFill/>${style}`)?.backgroundGradient).toBeUndefined();
  expect(
    parse(
      `<a:tableStyle><a:wholeTbl><a:tcStyle><a:fill>${gradient}</a:fill></a:tcStyle></a:wholeTbl></a:tableStyle>`,
    )?.backgroundGradient,
  ).toBeUndefined();
});
