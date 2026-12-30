import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

function namedSeries(name: string, index: number, color: string, values: number[]) {
  return chartSeries(values, color).replace(
    "<c:ser>",
    `<c:ser><c:idx val="${index}"/><c:tx><c:v>${name}</c:v></c:tx>`,
  );
}

const plot =
  `<c:barChart>${namedSeries("North", 0, "D7263D", [2, 5])}` +
  `${namedSeries("South", 1, "2563EB", [4, 1])}</c:barChart>`;
const affected = `<c:legend>
  <c:extLst><c:ext><c:legendPos val="b"/></c:ext></c:extLst>
  <c:legendPos val="r"/>
  <c:legendEntry>
    <c:extLst><c:ext><c:idx val="1"/></c:ext></c:extLst>
    <c:idx val="0"/><c:delete/>
  </c:legendEntry>
</c:legend>`;

test("PPTX keeps the visible legend series and position from direct settings #4303", async ({
  page,
}, info) => {
  const readPixels = (canvas: HTMLCanvasElement) => canvas.toDataURL();
  const display = await openChart(page, plot, 500, 300, affected);
  const actual = await display.evaluate(readPixels);
  await captureSlide(page, info, 4303);
  const reference = await (
    await openChart(
      page,
      plot,
      500,
      300,
      '<c:legend><c:legendPos val="r"/><c:legendEntry><c:idx val="0"/><c:delete/></c:legendEntry></c:legend>',
    )
  ).evaluate(readPixels);
  const decoy = await (
    await openChart(
      page,
      plot,
      500,
      300,
      '<c:legend><c:legendPos val="b"/><c:legendEntry><c:idx val="1"/><c:delete/></c:legendEntry></c:legend>',
    )
  ).evaluate(readPixels);
  expect(actual).toBe(reference);
  expect(actual).not.toBe(decoy);
});
