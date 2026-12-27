import { expect, test } from "@playwright/test";
import { colors, shape } from "./pptx-shape-fixture";
import { captureSlide, openSlide } from "./pptx-table-fixture";

test("PPTX saturation, hue, complement and grayscale color transforms #2453", async ({
  page: p,
}, info) => {
  const body = ['<a:satMod val="20000"/>', '<a:hueOff val="7200000"/>', "<a:comp/>", "<a:gray/>"]
    .map((tag, i) =>
      shape(20 + 170 * i, `<a:solidFill><a:srgbClr val="FF0000">${tag}</a:srgbClr></a:solidFill>`),
    )
    .join("");
  const canvas = await openSlide(p, body);
  await captureSlide(p, info, 2453);
  const [sat, hue, comp, gray] = await colors(canvas, [
    [80, 80],
    [250, 80],
    [420, 80],
    [590, 80],
  ]);
  expect(sat).toEqual([153, 102, 102]);
  expect(hue).toEqual([0, 255, 0]);
  expect(comp).toEqual([0, 255, 255]);
  expect(gray[0]).toBeGreaterThan(0);
  expect(gray[0]).toBeLessThan(255);
  expect(new Set(gray).size).toBe(1);
});
