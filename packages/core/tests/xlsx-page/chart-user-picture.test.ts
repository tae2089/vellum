import { expect, test } from "vitest";
import { chartPicturePaths } from "../../src/adapters/office-chart/extras/index.js";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { chartUserPictureWorkbook } from "./chart-user-picture-fixture.js";

async function parse(mode: Parameters<typeof chartUserPictureWorkbook>[0]) {
  const archive = await parseXlsxArchive(await chartUserPictureWorkbook(mode), "picture.xlsx");
  const chart = archive.sheets[0]?.charts?.[0]?.chart;
  if (!chart) throw new Error("Missing chart");
  return { chart, media: archive.media };
}

test("the chart drawing's internal image relation resolves to canonical workbook media #3734", async () => {
  const { chart, media } = await parse("linked");
  expect(chartPicturePaths(chart)).toEqual(["xl/media/chart-badge.png"]);
  expect(media?.get("xl/media/chart-badge.png")?.byteLength).toBeGreaterThan(0);
  expect(chart.extras?.userShapes).toContainEqual(
    expect.objectContaining({ kind: "picture", relId: "badge", path: "xl/media/chart-badge.png" }),
  );
  expect(
    chart.extras?.userShapes?.find((shape) => "kind" in shape && shape.kind === "picture"),
  ).not.toHaveProperty("image");
});

test.each(["missing", "external"] as const)(
  "chart drawing %s relationship keeps the omission and chart data #3734",
  async (mode) => {
    const { chart } = await parse(mode);
    expect(chartPicturePaths(chart)).toEqual([]);
    expect(chart.omittedFeatures).toContain("user shapes");
    expect(chart.series[0]?.values).toEqual([4, 8]);
  },
);
