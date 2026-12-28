import { expect, test } from "@playwright/test";
import { captureSlide, fill, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2493 a custom path can darken or lighten the parent shape fill", async ({ page }, info) => {
  const polygon = (left: number, right: number, mode: string) => {
    const points = [
      [left, 0],
      [right, 0],
      [right, 100],
      [left, 100],
    ];
    return `<a:path w="300" h="100" fill="${mode}" stroke="0">${points
      .map(([x, y], i) => {
        const tag = i ? "lnTo" : "moveTo";
        return `<a:${tag}><a:pt x="${x}" y="${y}"/></a:${tag}>`;
      })
      .join("")}<a:close/></a:path>`;
  };
  const geom = `<a:custGeom><a:pathLst>${polygon(0, 100, "norm")}${polygon(100, 200, "darken")}${polygon(200, 300, "lighten")}</a:pathLst></a:custGeom>`;
  const xml = shape(40, 40, geom + fill("3377BB"), "rect", 300, 100).replace(
    '<a:prstGeom prst="rect"/>',
    "",
  );
  const canvas = await openSlide(page, xml);
  const colors = await canvas.evaluate(pixels, [
    [90, 90],
    [190, 90],
    [290, 90],
  ]);
  expect(colors[0]).toEqual([51, 119, 187, 255]);
  expect(colors[1]?.[1]).toBeLessThan(105);
  expect(colors[2]?.[1]).toBeGreaterThan(155);
  await captureSlide(page, info, 2493);
});
