import { expect, test } from "vitest";
import { cellPaint } from "../src/adapters/pptx/pptx-table-paint.js";

test("PPTX ignores line fills when resolving the cell picture #2440", () => {
  const xml =
    '<a:lnTlToBr w="25400"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:prstDash val="dash"/></a:lnTlToBr><a:lnBlToTr><a:noFill/></a:lnBlToTr><a:blipFill><a:blip r:embed="pic"/></a:blipFill>';
  const paint = cellPaint(xml, new Map(), new Map([["pic", "ppt/media/fill.png"]]));
  expect(paint.fillImagePath).toBe("ppt/media/fill.png");
  expect(paint.fillColor).toBeUndefined();
  expect(paint.borders?.diagonalDown).toMatchObject({ width: 2, dashStyle: "dash" });
  expect(paint.borders?.diagonalUp).toBeNull();
});
