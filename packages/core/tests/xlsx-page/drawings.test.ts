import { expect, test } from "vitest";
import { extractAnchorPicsAndShapes } from "../../src/adapters/xlsx/xlsx-drawings.js";
import type { XlsxSheetImage, XlsxSheetShape } from "../../src/adapters/xlsx/xlsx-types.js";

function drawings(xml: string) {
  const images: XlsxSheetImage[] = [];
  const shapes: XlsxSheetShape[] = [];
  const warnings: string[] = [];
  extractAnchorPicsAndShapes(
    xml,
    { fromRow: 0, toRow: 4, fromCol: 0, toCol: 4 },
    new Map([
      ["img", "xl/media/p.png"],
      ["safe", "https://example.test/shape"],
      ["unsupported", "ftp://example.test/shape"],
    ]),
    () => true,
    images,
    shapes,
    warnings,
  );
  return { images, shapes, warnings };
}

const shape = (text: string, hidden = "0") =>
  `<xdr:sp><xdr:nvSpPr><xdr:cNvPr hidden="${hidden}"/></xdr:nvSpPr><xdr:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></xdr:txBody></xdr:sp>`;
const picture = (hidden: string) =>
  `<xdr:pic><xdr:nvPicPr><xdr:cNvPr hidden="${hidden}"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="img"/></xdr:blipFill></xdr:pic>`;
const group = (body: string, hidden = "0") =>
  `<xdr:grpSp><xdr:nvGrpSpPr><xdr:cNvPr hidden="${hidden}"/></xdr:nvGrpSpPr>${body}</xdr:grpSp>`;

test("XLSX excludes hidden pictures, shapes and nested group descendants #2827", () => {
  expect(drawings(shape("hidden", "1")).shapes).toHaveLength(0);
  expect(drawings(picture("true")).images).toHaveLength(0);
  expect(drawings(group(shape("inside"), "1")).shapes).toHaveLength(0);
  const nested = drawings(group(shape("sibling") + group(shape("inside") + picture("0"), "1")));
  expect(nested.shapes.map((item) => item.text)).toEqual(["sibling"]);
  expect(nested.images).toHaveLength(0);
  expect(drawings(picture("0")).images).toHaveLength(1);
});

test("XLSX shape stroke color does not become an explicit no-fill shape's brush #2602", () => {
  const line = '<a:ln w="28575"><a:solidFill><a:srgbClr val="DD0022"/></a:solidFill></a:ln>';
  const xml = (brush: string) => `<xdr:sp><xdr:spPr>${brush}${line}</xdr:spPr></xdr:sp>`;
  const transparent = drawings(xml("<a:noFill/> ")).shapes[0];
  expect(transparent?.stroke).toBe("#dd0022");
  expect(transparent?.fill).toBeUndefined();
  expect(
    drawings(xml('<a:solidFill><a:srgbClr val="00CC22"/></a:solidFill>')).shapes[0]?.fill,
  ).toBe("#00cc22");
});

test("XLSX shape links are resolved from cNvPr and checked by the URL policy #2604", () => {
  const xml = (id: string) =>
    shape("Linked").replace(
      '<xdr:cNvPr hidden="0"/>',
      `<xdr:cNvPr><a:hlinkClick r:id="${id}"/></xdr:cNvPr>`,
    );
  expect(drawings(xml("safe")).shapes[0]?.href).toBe("https://example.test/shape");
  expect(drawings(xml("unsupported")).shapes[0]?.href).toBeUndefined();
  expect(drawings(xml("missing")).shapes[0]?.href).toBeUndefined();
});
