import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

const plot = `<c:barChart>${chartSeries([1, 5])}</c:barChart>`;
const ticks = (value: "in" | "out", decoys = "") =>
  `${plot}<c:catAx>${decoys}<c:majorTickMark val="${value}"/></c:catAx>`;

test("PPTX renders the chart axis's own tick direction instead of a nested decoy #4301", async ({
  page,
}, info) => {
  const decoys =
    '<!-- <c:majorTickMark val="out"/> --><c:extLst><c:ext><c:majorTickMark val="cross"/></c:ext></c:extLst>';
  const readPixels = (canvas: HTMLCanvasElement) => canvas.toDataURL();
  const actual = await openChart(page, ticks("in", decoys));
  const rendered = await actual.evaluate(readPixels);
  await captureSlide(page, info, 4301);
  const inward = await (await openChart(page, ticks("in"))).evaluate(readPixels);
  const outward = await (await openChart(page, ticks("out"))).evaluate(readPixels);
  expect(rendered).toBe(inward);
  expect(rendered).not.toBe(outward);
});
