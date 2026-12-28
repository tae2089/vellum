import { expect, it } from "vitest";
import { walkShapeTree } from "../../src/adapters/pptx/pptx-shapes.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

const paint = (fill: string) =>
  walkShapeTree(
    `<p:pic><p:blipFill><a:blip r:embed="picture"/></p:blipFill><p:spPr>${fill}</p:spPr></p:pic>`,
    {
      rels: new Map([["picture", "ppt/media/pic.png"]]),
      chartMap: new Map(),
      theme: parseThemeColors(""),
      slideNumber: 1,
    },
  ).images[0];

it("#3457 retains the full picture background gradient or pattern", () => {
  const image = paint(
    '<a:gradFill rotWithShape="0"><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="FFFF00"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>',
  );
  expect(image?.fillGradient).toMatchObject({
    rotWithShape: false,
    stops: [
      { pos: 0, color: "#ff0000" },
      { pos: 1, color: "#ffff00" },
    ],
  });
  expect(
    paint(
      '<a:pattFill prst="horz"><a:fgClr><a:srgbClr val="0000FF"/></a:fgClr><a:bgClr><a:srgbClr val="FFFFFF"/></a:bgClr></a:pattFill>',
    )?.fillPattern,
  ).toMatchObject({ fgColor: "#0000ff", bgColor: "#ffffff" });
});

it("#3457 keeps ordinary solid fills and leaves noFill unset", () => {
  expect(paint('<a:solidFill><a:srgbClr val="115588"/></a:solidFill>')?.fillColor).toBe("#115588");
  expect(paint("<a:noFill/>")?.fillColor).toBeUndefined();
});
