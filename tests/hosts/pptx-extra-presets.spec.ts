import { expect, test } from "@playwright/test";
import { colors, shape } from "./pptx-shape-fixture";
import { captureSlide, fill, openSlide } from "./pptx-table-fixture";

test("PPTX presets keep silhouettes, holes and unsupported-shape warning #2445", async ({
  page: p,
}, info) => {
  const names = [
    "octagon",
    "heart",
    "star8",
    "donut",
    "leftRightArrow",
    "flowChartDecision",
    "mathPlus",
    "gear6",
    "unrecognizedShape",
  ];
  const content = names
    .map((name, i) =>
      shape(20 + 130 * (i % 5), fill("0000FF"), name, "", 30 + 150 * Math.floor(i / 5), 100, 100),
    )
    .join("");
  const canvas = await openSlide(p, content);
  const white = [255, 255, 255],
    blue = [0, 0, 255];
  expect(
    await colors(canvas, [
      [23, 33],
      [70, 80],
      [153, 33],
      [200, 80],
      [283, 33],
      [330, 80],
      [460, 80],
      [460, 40],
      [543, 33],
      [590, 80],
      [24, 184],
      [70, 230],
      [155, 185],
      [200, 230],
      [330, 230],
      [590, 230],
    ]),
  ).toEqual([
    white,
    blue,
    white,
    blue,
    white,
    blue,
    white,
    blue,
    white,
    blue,
    white,
    blue,
    white,
    blue,
    blue,
    white,
  ]);
  await p.getByTestId("document-warnings-toggle").click();
  await expect(p.getByTestId("document-warnings-banner")).toContainText("PPTX");
  await captureSlide(p, info, 2445);
});
