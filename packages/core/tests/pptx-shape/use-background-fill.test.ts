import { expect, it } from "vitest";
import { walkShapeTree } from "../../src/adapters/pptx/pptx-shapes.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2576 retains an otherwise empty useBgFill shape, but not useBgFill=false", () => {
  const shape = (flag: string) =>
    `<p:sp useBgFill="${flag}"><p:spPr><a:prstGeom prst="ellipse"/><a:noFill/></p:spPr></p:sp>`;
  const background = { color: "#aaee99", width: 720, height: 405 };
  const slide = walkShapeTree(shape("1") + shape("false"), {
    rels: new Map(),
    chartMap: new Map(),
    theme: parseThemeColors(""),
    slideNumber: 1,
    slideBackgroundFill: background,
  });
  expect(slide.textBoxes).toHaveLength(1);
  expect(slide.textBoxes[0]?.useSlideBackground).toBe(background);
});
