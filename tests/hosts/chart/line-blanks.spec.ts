import { expect, type Page, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { openChart } from "./chart-fixture";

async function draw(page: Page, mode: string) {
  const series =
    '<c:lineChart><c:ser><c:spPr><a:ln><a:solidFill><a:srgbClr val="FF0080"/></a:solidFill></a:ln></c:spPr><c:cat><c:v>A</c:v><c:v>B</c:v><c:v>C</c:v></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>4</c:v></c:pt><c:pt idx="2"><c:v>4</c:v></c:pt></c:numLit></c:val></c:ser></c:lineChart>';
  const axis = '<c:valAx><c:scaling><c:min val="0"/><c:max val="4"/></c:scaling></c:valAx>';
  const canvas = await openChart(page, series + axis, 500, 300, `<c:dispBlanksAs val="${mode}"/>`);
  return canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    return [48, 312].map(
      (y) =>
        ctx
          .getImageData(
            Math.round(297 * s),
            Math.round(y * s),
            Math.round(8 * s),
            Math.round(8 * s),
          )
          .data.filter(
            (r, i, d) =>
              i % 4 === 0 && r === 255 && (d[i + 1] ?? 255) < 165 && (d[i + 2] ?? 255) < 225,
          ).length,
    );
  });
}

test("#2519 span bridges the gap while zero falls down to the axis", async ({ page }, info) => {
  const span = await draw(page, "span");
  const zero = await draw(page, "zero");
  expect(span[0]).toBeGreaterThan(6);
  expect(span[1]).toBe(0);
  expect(zero[1]).toBeGreaterThan(6);
  expect(zero[0]).toBe(0);
  await captureSlide(page, info, 2519);
});
