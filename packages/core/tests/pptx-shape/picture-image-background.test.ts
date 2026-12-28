import { expect, it } from "vitest";
import { collectSlideMediaPaths } from "../../src/adapters/pptx/pptx-geometry.js";
import { walkShapeTree } from "../../src/adapters/pptx/pptx-shapes.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

const xml = `<p:pic><p:blipFill><a:blip r:embed="front"><a:alphaModFix amt="75000"/></a:blip><a:srcRect t="10000"/></p:blipFill><p:spPr><a:blipFill><a:blip r:embed="back"><a:alphaModFix amt="40000"/></a:blip><a:srcRect l="20000"/><a:stretch><a:fillRect r="25000"/></a:stretch></a:blipFill></p:spPr></p:pic>`;

it("#3746 separates foreground and background picture paths, crops, and opacity", () => {
  const elements = walkShapeTree(xml, {
    rels: new Map([
      ["front", "ppt/media/front.png"],
      ["back", "ppt/media/back.png"],
    ]),
    chartMap: new Map(),
    theme: parseThemeColors(""),
    slideNumber: 1,
  });
  expect(elements.images[0]).toMatchObject({
    mediaPath: "ppt/media/front.png",
    opacity: 0.75,
    srcRect: { l: 0, t: 0.1 },
    fillImage: {
      path: "ppt/media/back.png",
      srcRect: { l: 0.2, t: 0 },
      fillRect: { r: 0.25 },
      opacity: 0.4,
    },
  });
  expect(
    collectSlideMediaPaths({
      slideIndex: 1,
      title: "Picture",
      backgroundColor: "#ffffff",
      ...elements,
    }),
  ).toEqual(["ppt/media/front.png", "ppt/media/back.png"]);
});
