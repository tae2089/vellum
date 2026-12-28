import { expect, test } from "@playwright/test";
import { chartSeries, openChart } from "./chart-fixture";

test("#3385 style 42 paints glossy gradient bars while explicit effectLst stays flat", async ({
  page,
}) => {
  const sampleBarGradient = async (serSpPr: string) => {
    const canvas = await openChart(
      page,
      `<c:barChart><c:ser><c:idx val="0"/><c:order val="0"/>${serSpPr}<c:val><c:numLit><c:ptCount val="1"/><c:pt idx="0"><c:v>10</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart>`,
      500,
      300,
      "",
      '<c:style val="42"/>',
    );
    return canvas.evaluate((c: HTMLCanvasElement) => {
      const ctx = c.getContext("2d");
      if (!ctx) throw new Error("Missing canvas context");
      const s = c.width / 720;
      const y = Math.round(140 * s);
      const row = ctx.getImageData(0, y, c.width, 1).data;
      // Collect x coordinates belonging to the blue #3366CC bar itself.
      const barXs: number[] = [];
      for (let x = Math.round(60 * s); x < Math.round(520 * s); x++) {
        const i = x * 4;
        if ((row[i + 2] ?? 0) > (row[i] ?? 0) + 40) barXs.push(x);
      }
      const leftX = barXs[Math.min(4, barXs.length - 1)] ?? 0;
      const rightX = barXs[Math.max(0, barXs.length - 5)] ?? 0;
      const left = Array.from(row.slice(leftX * 4, leftX * 4 + 3));
      const right = Array.from(row.slice(rightX * 4, rightX * 4 + 3));
      return { left, right, width: barXs.length };
    });
  };

  const glossy = await sampleBarGradient(
    '<c:spPr><a:solidFill><a:srgbClr val="3366CC"/></a:solidFill></c:spPr>',
  );
  expect(glossy.width).toBeGreaterThan(20);
  // Gloss highlight makes the leading edge noticeably brighter than the trailing edge.
  expect((glossy.left[0] ?? 0) - (glossy.right[0] ?? 0)).toBeGreaterThan(15);

  const flat = await sampleBarGradient(
    '<c:spPr><a:solidFill><a:srgbClr val="3366CC"/></a:solidFill><a:effectLst/></c:spPr>',
  );
  expect(flat.width).toBeGreaterThan(20);
  expect(Math.abs((flat.left[0] ?? 0) - (flat.right[0] ?? 0))).toBeLessThanOrEqual(2);
});

test("#3385 bar3DChart paints 3D walls and floor with explicit override precedence", async ({
  page,
}) => {
  const canvas = await openChart(
    page,
    `<c:bar3DChart>${chartSeries([3, 7], "2563EB")}</c:bar3DChart>`,
    500,
    300,
    '<c:view3D/><c:backWall><c:spPr><a:solidFill><a:srgbClr val="22CC88"/></a:solidFill></c:spPr></c:backWall><c:floor><c:spPr><a:solidFill><a:srgbClr val="EE7722"/></a:solidFill></c:spPr></c:floor>',
    '<c:style val="42"/>',
  );
  const counts = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let backWallHits = 0;
    let floorHits = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i] ?? 0;
      const g = data[i + 1] ?? 0;
      const b = data[i + 2] ?? 0;
      if (Math.abs(r - 0x22) <= 4 && Math.abs(g - 0xcc) <= 4 && Math.abs(b - 0x88) <= 4)
        backWallHits++;
      if (Math.abs(r - 0xee) <= 4 && Math.abs(g - 0x77) <= 4 && Math.abs(b - 0x22) <= 4)
        floorHits++;
    }
    return { backWallHits, floorHits };
  });
  expect(counts.backWallHits).toBeGreaterThan(200);
  expect(counts.floorHits).toBeGreaterThan(100);
});
