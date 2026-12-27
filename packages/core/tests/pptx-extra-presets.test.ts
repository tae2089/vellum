import { expect, test } from "vitest";
import { supportedShape } from "../src/adapters/pptx/pptx-extra-presets.js";

test("PPTX knows additional presets and flags unsupported types #2445", () => {
  for (const name of "octagon star8 heart cloud sun moon lightningBolt can cube donut noSmoking blockArc foldedCorner smileyFace leftRightArrow uturnArrow bentArrow curvedRightArrow cloudCallout borderCallout1 ribbon2 wave flowChartDecision bracePair bracketPair leftBrace rightBracket pie chord teardrop frame halfFrame corner diagStripe plaque gear6 funnel mathPlus mathNotEqual actionButtonHome snip1Rect round2SameRect".split(
    " ",
  ))
    expect(supportedShape(name)).toBe(true);
  expect(supportedShape("unrecognizedShape")).toBe(false);
  expect(supportedShape("constructor")).toBe(false);
});
