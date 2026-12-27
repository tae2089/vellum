import { expect, it } from "vitest";
import { parsePictureStyle, pictureLinkBounds } from "../src/adapters/xlsx/xlsx-picture.js";

it("uses a rotated picture's bounding box as its hyperlink area", () => {
  const style = parsePictureStyle(
    '<xdr:spPr><a:xfrm rot="5400000" flipV="true"/></xdr:spPr><a:hlinkClick r:id="h"/>',
    new Map([["h", "https://example.com"]]),
  );
  expect(style.href).toBe("https://example.com");
  expect(style.flipV).toBe(true);
  const b = pictureLinkBounds({ x: 10, y: 30, width: 80, height: 40 }, style.rot);
  expect(b.x).toBeCloseTo(30);
  expect(b.y).toBeCloseTo(10);
  expect(b.width).toBeCloseTo(40);
  expect(b.height).toBeCloseTo(80);
});

it("does not turn package-relative paths into external hyperlinks", () => {
  expect(
    parsePictureStyle('<a:hlinkClick r:id="h"/>', new Map([["h", "xl/worksheets/sheet1.xml"]]))
      .href,
  ).toBeUndefined();
});
