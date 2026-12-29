import { expect, test } from "@playwright/test";
import { fill, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

const shadow = (blurRad: number) =>
  `<a:effectLst><a:outerShdw dist="152400" dir="2700000" blurRad="${blurRad}"><a:srgbClr val="000000"><a:alpha val="60000"/></a:srgbClr></a:outerShdw></a:effectLst>`;

test("#3943 renders direct sharp and blurred outer shadows on PPTX shapes without warning", async ({
  page,
}) => {
  const canvas = await openSlide(
    page,
    shape(60, 60, fill("44AA77") + shadow(0), "rect", 100, 60) +
      shape(240, 60, fill("44AA77") + shadow(63500), "rect", 100, 60),
  );
  // 152400 EMU = 12pt at 45 deg -> offset (+8.49, +8.49).
  // Sharp shape: (60..160, 60..120), shadow at (68.5..168.5, 68.5..128.5).
  // Blurred shape: (240..340, 60..120), shadow spreads past 348.5 / 128.5.
  const pts: [number, number][] = [
    [164, 124], // inside sharp shadow
    [172, 132], // outside sharp shadow (should remain white)
    [344, 124], // inside blurred shadow
    [351, 124], // outside unblurred edge, reached by blurRad=63500 (5pt)
  ];
  const result = await canvas.evaluate(pixels, pts);
  expect(result[0]?.[0]).toBeLessThan(180);
  expect(result[1]).toEqual([255, 255, 255, 255]);
  expect(result[2]?.[0]).toBeLessThan(200);
  expect(result[3]?.[0]).toBeLessThan(250);
  await expect(page.getByTestId("document-warnings-toggle")).toHaveCount(0);
});

test("#3943 keeps unsupported effect warning for inner shadow", async ({ page }) => {
  await openSlide(
    page,
    shape(60, 60, `${fill("44AA77")}<a:effectLst><a:innerShdw/></a:effectLst>`, "rect", 100, 60),
  );
  await expect(page.getByTestId("document-warnings-toggle")).toHaveCount(1);
});
