import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { barChart, chartSlide, chartXml, series } from "./chart-deck";

test("PPTX chart shows its data table under the plot #3391", async ({ page: p }, info) => {
  const table =
    '<c:dTable><c:showHorzBorder val="1"/><c:showVertBorder val="1"/><c:showOutline val="1"/><c:showKeys val="1"/></c:dTable>';
  const months = ["Jan", "Feb", "Mar"];
  const plot =
    barChart(series(0, "North", months, [8, 14, 11]) + series(1, "South", months, [6, 9, 16])) +
    table;
  const slide = chartSlide(chartXml(plot));
  await openSlide(p, slide.tree, slide.files);
  await captureSlide(p, info, 3391);
  // The series keys of the table are the only colored marks left of the plot near the bottom.
  const keys = await p
    .locator(".viewport canvas")
    .first()
    .evaluate((c: HTMLCanvasElement) => {
      const top = Math.floor(c.height * 0.7);
      const width = Math.floor(c.width * 0.1);
      const data = c.getContext("2d")?.getImageData(0, top, width, c.height - top).data;
      let count = 0;
      for (let i = 0; i < (data?.length ?? 0); i += 4) {
        const [r, g, b] = [data?.[i] ?? 0, data?.[i + 1] ?? 0, data?.[i + 2] ?? 0];
        if (r < 90 && Math.max(g, b) > 150) count += 1;
      }
      return count;
    });
  expect(keys).toBeGreaterThan(20);
});

for (const { date1904, expected } of [
  { date1904: true, expected: "1904-01-02" },
  { date1904: false, expected: "1900-01-01" },
]) {
  test(`PPTX chart data table and label share the ${date1904 ? "1904" : "1900"} epoch #4094`, async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const original = CanvasRenderingContext2D.prototype.fillText;
      const rows = new Map<string, Set<number>>();
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
        const positions = rows.get(text) ?? new Set<number>();
        positions.add(y);
        rows.set(text, positions);
        return original.call(this, text, x, y, maxWidth);
      };
      Object.assign(window, { chartTextRows: rows });
    });

    const data = series(0, "Date", ["January"], [1]).replace(
      "<c:numLit>",
      "<c:numLit><c:formatCode>yyyy-mm-dd</c:formatCode>",
    );
    const labels =
      '<c:dLbls><c:showVal val="1"/><c:dLblPos val="inEnd"/><c:numFmt formatCode="yyyy-mm-dd" sourceLinked="0"/></c:dLbls>';
    const table = '<c:dTable><c:showOutline val="1"/></c:dTable>';
    const seriesChart = barChart(data).replace("</c:barChart>", `${labels}</c:barChart>`);
    const xml = chartXml(seriesChart + table).replace(
      "<c:valAx>",
      '<c:valAx><c:numFmt formatCode="0.0" sourceLinked="0"/>',
    );
    const slide = chartSlide(
      xml.replace("<c:chart>", `<c:date1904 val="${Number(date1904)}"/><c:chart>`),
    );
    await openSlide(page, slide.tree, slide.files);

    await expect
      .poll(() =>
        page.evaluate((text) => {
          const rows = (window as unknown as { chartTextRows: Map<string, Set<number>> })
            .chartTextRows;
          const tableRows = rows.get("Date");
          const matchingRows = [...(rows.get(text) ?? [])];
          return {
            table: matchingRows.some((y) => tableRows?.has(y)),
            point: matchingRows.some((y) => !tableRows?.has(y)),
          };
        }, expected),
      )
      .toEqual({ table: true, point: true });
  });
}
