import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

const plot = `<c:barChart>${chartSeries([2, 8])}</c:barChart>`;
const chartAxes = (maximum: number, unit: number, extension = "") => `
  <c:catAx><c:crossesAt val="0"/></c:catAx>
  <c:valAx>
    ${extension}
    <c:scaling><c:min val="0"/><c:max val="${maximum}"/></c:scaling>
    <c:majorUnit val="${unit}"/>
  </c:valAx>
`;
const decoy = `<c:extLst><c:ext>
  <c:scaling><c:min val="0"/><c:max val="50"/></c:scaling><c:majorUnit val="10"/>
</c:ext></c:extLst>`;

test("PPTX draws the axis scale and spacing of the actual chart metadata #4302", async ({
  page,
}, info) => {
  const readPixels = (canvas: HTMLCanvasElement) => canvas.toDataURL();
  const contaminated = await openChart(page, plot + chartAxes(10, 2, decoy));
  const actual = await contaminated.evaluate(readPixels);
  await captureSlide(page, info, 4302);
  const innerScale = await (await openChart(page, plot + chartAxes(10, 2))).evaluate(readPixels);
  const extensionScale = await (await openChart(page, plot + chartAxes(50, 10))).evaluate(
    readPixels,
  );
  expect(actual).toBe(innerScale);
  expect(actual).not.toBe(extensionScale);
});
