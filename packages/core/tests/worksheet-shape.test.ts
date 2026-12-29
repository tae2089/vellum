import { expect, it } from "vitest";
import { readDrawingShape } from "../src/adapters/xlsx/xlsx-drawings.js";
import { parseShapeStyle, positionShapeRuns } from "../src/adapters/xlsx/xlsx-shape.js";

it("keeps worksheet run formatting and logical search offsets across paragraphs", () => {
  const parsed = parseShapeStyle(`<xdr:txBody><a:p>
 <a:r><a:rPr b="1"><a:solidFill><a:srgbClr val="ff0000"/></a:solidFill></a:rPr><a:t>AA</a:t></a:r>
 <a:r><a:rPr i="1"/><a:t>&amp;</a:t></a:r></a:p><a:p><a:r><a:t>한글</a:t></a:r></a:p></xdr:txBody>`);
  expect(parsed.text).toBe("AA&\n한글");
  const runs = positionShapeRuns(
    { ...parsed, fromCol: 0, fromRow: 0, toCol: 1, toRow: 1 },
    { x: 0, y: 0, width: 100, height: 60 },
    (text) => text.length * 10,
  );
  expect(runs[0]).toMatchObject({ bold: true, color: "#ff0000", offset: 0 });
  expect(runs[1]).toMatchObject({ bold: false, italic: true, offset: 2 });
  expect(runs[2]).toMatchObject({ offset: 4 });
  for (const [i, x] of [19.6, 34.6, 19.6].entries()) expect(runs[i]?.x).toBeCloseTo(x);
});

it("resolves workbook theme schemeClr for shape fill, stroke, gradient, and run text (#3944)", () => {
  const theme = new Map([
    ["accent1", "#dc2626"],
    ["accent2", "#16a34a"],
  ]);
  const solid = readDrawingShape(
    `<xdr:sp><xdr:spPr><a:prstGeom prst="rect"/><a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:ln w="19050"><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></a:ln></xdr:spPr></xdr:sp>`,
    () => undefined,
    theme,
  );
  expect(solid?.fill).toBe("#dc2626");
  expect(solid?.stroke).toBe("#16a34a");

  const grad = readDrawingShape(
    `<xdr:sp><xdr:spPr><a:prstGeom prst="rect"/><a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="accent1"/></a:gs><a:gs pos="100000"><a:schemeClr val="accent2"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill></xdr:spPr><xdr:txBody><a:p><a:r><a:rPr><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:rPr><a:t>Hi</a:t></a:r></a:p></xdr:txBody></xdr:sp>`,
    () => undefined,
    theme,
  );
  expect(grad?.gradient?.stops.map((s) => s.color)).toEqual(["#dc2626", "#16a34a"]);
  expect(grad?.textBox.paragraphs[0]?.runs[0]?.color).toBe("#dc2626");

  const tinted = readDrawingShape(
    `<xdr:sp><xdr:spPr><a:prstGeom prst="rect"/><a:solidFill><a:schemeClr val="accent1"><a:tint val="50000"/></a:schemeClr></a:solidFill></xdr:spPr></xdr:sp>`,
    () => undefined,
    theme,
  );
  expect(tinted?.fill).toBeDefined();
  expect(tinted?.fill).not.toBe("#dc2626");
});
