import { expect, it } from "vitest";
import { parseGraphicTable } from "../../src/adapters/pptx/pptx-helpers.js";
import { readPptxTableStyleCatalog } from "../../src/adapters/pptx/pptx-shape/custom-table-style.js";

const id = "{BE3ED631-966C-4EF2-96FD-B093547AC862}";
const image = '<a:blipFill><a:blip r:embed="img"/><a:tile/></a:blipFill>';
const pattern =
  '<a:pattFill prst="horz"><a:fgClr><a:srgbClr val="2266BB"/></a:fgClr><a:bgClr><a:srgbClr val="FFFFFF"/></a:bgClr></a:pattFill>';
const style = readPptxTableStyleCatalog(
  `<a:tblStyle styleId="${id}"><a:tblBg><a:fill>${image}</a:fill></a:tblBg></a:tblStyle>`,
  new Map([["img", "ppt/media/catalog.png"]]),
);
const parse = (props: string) =>
  parseGraphicTable(
    `<a:tbl><a:tblPr>${props}</a:tblPr><a:tr><a:tc><a:tcPr><a:noFill/></a:tcPr></a:tc></a:tr></a:tbl>`,
    { x: 0, y: 0, width: 200, height: 80 },
    undefined,
    new Map([["img", "ppt/media/slide.png"]]),
    style,
  );

it("#3737 keeps each background's image relationships scoped to its own part", () => {
  const linked = `<a:tableStyleId>${id}</a:tableStyleId>`;
  expect(parse(linked)).toMatchObject({
    backgroundImage: { path: "ppt/media/catalog.png", tile: { scaleX: 1, scaleY: 1 } },
    cells: [[{ noFill: true }]],
  });
  expect(parse(linked + image)?.backgroundImage?.path).toBe("ppt/media/slide.png");
  expect(parse(`${linked}<a:noFill/>`)?.backgroundImage).toBeUndefined();
});

it("#3737 retains a whole-table pattern and does not mistake a cell pattern for it", () => {
  expect(parse(pattern)?.backgroundPattern).toMatchObject({
    fgColor: "#2266bb",
    bgColor: "#ffffff",
  });
  expect(
    parse(
      `<a:tableStyle><a:wholeTbl><a:tcStyle><a:fill>${pattern}</a:fill></a:tcStyle></a:wholeTbl></a:tableStyle>`,
    )?.backgroundPattern,
  ).toBeUndefined();
});
