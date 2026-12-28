import { expect, it } from "vitest";
import { resolveGroupFill } from "../../src/adapters/pptx/pptx-style-refs.js";

it("#2485 nested grpFill keeps the frame where the gradient was declared", () => {
  const gradient =
    '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>';
  const parentFrame = { x: 40, y: 40, width: 200, height: 100 };
  const parent = resolveGroupFill(gradient, new Map(), undefined, null, parentFrame);
  const nested = resolveGroupFill("<a:grpFill/>", new Map(), undefined, parent, {
    x: 50,
    y: 50,
    width: 80,
    height: 70,
  });
  expect(nested?.fillGradient?.frame).toEqual(parentFrame);
});
