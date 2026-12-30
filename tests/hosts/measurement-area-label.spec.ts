import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { MeasurementItem } from "../../packages/core/src/measurement.ts";
import type { VellumMeasurementLayerElement } from "../../packages/ui/src/components/measurement-layer.ts";

function area(id: string, label: string, coordinates: number[][]): MeasurementItem {
  return {
    id,
    kind: "area",
    pageIndex: 0,
    label,
    points: coordinates.map(([x, y]) => ({ x, y })),
    scale: { pixelsPerUnit: 1, unit: "px" },
  };
}

const lShape = [
  [30, 50],
  [180, 50],
  [180, 80],
  [60, 80],
  [60, 200],
  [30, 200],
];
const rectangle = [
  [255, 50],
  [420, 50],
  [420, 130],
  [255, 130],
];
const thin = [
  [55, 275],
  [160, 275],
  [160, 281],
  [55, 281],
];

test("#4276 keeps area labels tied to their polygon across equivalent vertices", async ({
  page,
}) => {
  await page.goto("/");
  const layerUrl = `/@fs/${resolve("packages/ui/dist/components/measurement-layer.js")}`;
  const records = [
    area("concave", "L-shaped area", lShape),
    area("rectangle", "Rectangle", rectangle),
    area("thin", "Narrow area · 630 px²", thin),
    {
      ...area("distance", "Distance", [
        [280, 230],
        [420, 230],
      ]),
      kind: "distance" as const,
    },
    {
      ...area("perimeter", "Perimeter", [
        [280, 300],
        [380, 300],
        [380, 360],
      ]),
      kind: "perimeter" as const,
    },
  ];
  await page.evaluate(
    async ({ layerUrl, records }) => {
      await import(layerUrl);
      const layer = document.createElement(
        "vellum-measurement-layer",
      ) as VellumMeasurementLayerElement;
      layer.style.cssText = "width: 600px; height: 400px; margin: 24px auto";
      layer.measurements = records;
      document.body.replaceChildren(layer);
    },
    { layerUrl, records },
  );
  const layer = page.locator("vellum-measurement-layer");
  await expect(layer.locator(".measurement-item")).toHaveCount(records.length);
  await layer.screenshot({ path: test.info().outputPath("area-labels.png") });

  const text = (id: string) => layer.locator(`[data-measurement-id="${id}"] text`);
  const bounds = (id: string) =>
    text(id).evaluate((element: SVGTextElement) => {
      const box = element.getBBox();
      const transform = element.getCTM();
      if (!transform) throw new Error("Measurement label has no SVG transform");
      const topLeft = new DOMPoint(box.x, box.y).matrixTransform(transform);
      const bottomRight = new DOMPoint(box.x + box.width, box.y + box.height).matrixTransform(
        transform,
      );
      return { left: topLeft.x, top: topLeft.y, right: bottomRight.x, bottom: bottomRight.y };
    });
  const inside = (
    box: Awaited<ReturnType<typeof bounds>>,
    [left, top, right, bottom]: [number, number, number, number],
  ) => box.left >= left && box.top >= top && box.right <= right && box.bottom <= bottom;

  const before = await bounds("concave");
  expect(inside(before, [30, 50, 180, 80])).toBe(true);
  const rectangleBefore = await bounds("rectangle");
  expect(inside(rectangleBefore, [255, 50, 420, 130])).toBe(true);
  expect(inside(await bounds("thin"), [0, 0, 600, 400])).toBe(true);
  const thinCallout = layer.locator('[data-measurement-id="thin"] line');
  await expect(thinCallout).toHaveCSS("visibility", "visible");
  await expect(layer.locator('[data-measurement-id="concave"] line')).toHaveCSS(
    "visibility",
    "hidden",
  );
  await expect(layer.locator('[data-measurement-id="rectangle"] line')).toHaveCSS(
    "visibility",
    "hidden",
  );
  const leader = await thinCallout.evaluate((element: SVGLineElement) => ({
    x: element.x1.baseVal.value,
    y: element.y1.baseVal.value,
    tip: element.y2.baseVal.value,
  }));
  expect(leader.x).toBeGreaterThan(55);
  expect(leader.x).toBeLessThan(160);
  expect(leader.y).toBeGreaterThan(275);
  expect(leader.y).toBeLessThan(281);
  const thinLabel = await bounds("thin");
  expect(thinLabel.bottom).toBeLessThanOrEqual(leader.tip);
  expect(leader.tip).toBeLessThan(275);
  await expect(text("distance")).toHaveAttribute("y", "224");
  await expect(text("perimeter")).toHaveAttribute("y", "314");

  await layer.evaluate((element: VellumMeasurementLayerElement) => {
    element.measurements = element.measurements.map((item) => {
      if (item.id !== "concave" && item.id !== "rectangle") return item;
      const [first, second, ...rest] = item.points;
      const subdivision = { x: (first.x + second.x) / 2, y: first.y };
      return { ...item, points: [...rest, first, subdivision, second].reverse() };
    });
    return element.updateComplete;
  });
  expect(await bounds("concave")).toEqual(before);
  expect(await bounds("rectangle")).toEqual(rectangleBefore);
});
