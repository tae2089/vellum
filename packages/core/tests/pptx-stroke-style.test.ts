import { expect, test } from "vitest";
import { parseShapeFillStroke } from "../src/adapters/pptx/pptx-style-refs.js";

test("PPTX gradient line is kept separate from shape fill #2451", () => {
  const props = parseShapeFillStroke(
    '<p:spPr><a:ln w="76200" cmpd="dbl"><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst></a:gradFill></a:ln></p:spPr>',
    new Map(),
  );
  expect(props.fillGradient).toBeUndefined();
  expect(props.strokeGradient?.stops).toHaveLength(2);
  expect(props.doubleStroke).toBe(true);
  expect(props.strokeWidth).toBe(6);
});
