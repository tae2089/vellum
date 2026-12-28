import { expect, type Page, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

async function drawLegend(page: Page, useNames: boolean) {
  const named = (xml: string, n: number) =>
    useNames ? xml.replace("<c:ser>", `<c:ser><c:tx><c:v>Series ${n}</c:v></c:tx>`) : xml;
  const canvas = await openChart(
    page,
    `<c:barChart>${named(chartSeries([3, 4]), 1)}${named(chartSeries([2, 1], "0080FF"), 2)}</c:barChart>`,
    500,
    300,
    "<c:legend/>",
  );
  return canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const strip = ctx.getImageData(
      Math.round(125 * s),
      Math.round(323 * s),
      Math.round(340 * s),
      Math.round(15 * s),
    ).data;
    return Array.from(strip)
      .filter((_, i) => i % 4 === 0)
      .map((v) => (v < 175 ? "#" : "."))
      .join("");
  });
}

test("#2708 unnamed series legend looks like explicit Series 1 and Series 2", async ({
  page,
}, info) => {
  const explicit = await drawLegend(page, true);
  const implicit = await drawLegend(page, false);
  expect(explicit).toContain("####");
  expect([...implicit].filter((pixel, index) => pixel !== explicit[index]).length).toBe(0);
  await captureSlide(page, info, 2708);
});
