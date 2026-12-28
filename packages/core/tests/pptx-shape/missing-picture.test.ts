import { expect, it } from "vitest";
import { walkShapeTree } from "../../src/adapters/pptx/pptx-shapes.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2830 retains linked-only and unresolved pictures in the PPTX draw order", () => {
  const pic = (attr: string, label: string) =>
    `<p:pic><p:nvPicPr><p:cNvPr id="2" name="${label}"/></p:nvPicPr><p:blipFill><a:blip ${attr}/></p:blipFill><p:spPr><a:xfrm><a:off x="508000" y="508000"/><a:ext cx="1524000" cy="1016000"/></a:xfrm></p:spPr></p:pic>`;
  const slide = walkShapeTree(
    pic('r:link="external"', "Linked image") + pic('r:embed="missing"', "Missing image"),
    {
      rels: new Map([["external", "https://example.invalid/remote.png"]]),
      chartMap: new Map(),
      theme: parseThemeColors(""),
      slideNumber: 1,
    },
  );
  expect(slide.elements.map(({ kind }) => kind)).toEqual(["image", "image"]);
  expect(
    slide.images.map((image) => [image.width, image.height, image.mediaPath.split("/").at(-1)]),
  ).toEqual([
    [120, 80, "Linked image"],
    [120, 80, "Missing image"],
  ]);
});
