import { expect, test } from "@playwright/test";
import { chartSeries, openChart } from "./chart-fixture";

for (const explicit of [false, true]) {
  test(`#3751 paints ${explicit ? "the direct" : "the inherited"} plot fill separately from the frame`, async ({
    page,
  }) => {
    const theme =
      '<a:theme><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="990800"/></a:accent1></a:clrScheme></a:themeElements></a:theme>';
    const direct = explicit
      ? '<c:spPr><a:solidFill><a:srgbClr val="95DEED"/></a:solidFill></c:spPr>'
      : "";
    const canvas = await openChart(
      page,
      `<c:barChart>${chartSeries([2, 5], "12569A")}</c:barChart>${direct}`,
      500,
      300,
      "",
      '<c:style val="35"/>',
      { "ppt/theme/theme1.xml": new TextEncoder().encode(theme) },
    );
    const [outer, inner] = await canvas.evaluate((c: HTMLCanvasElement) => {
      const ctx = c.getContext("2d");
      if (!ctx) throw new Error("Missing canvas context");
      const s = c.width / 720;
      return [50, 95].map((x) =>
        Array.from(ctx.getImageData(Math.round(x * s), Math.round(72 * s), 1, 1).data.slice(0, 3)),
      );
    });
    expect(outer).toEqual([255, 255, 255]);
    if (explicit) {
      expect(inner).toEqual([149, 222, 237]);
    } else {
      expect(inner?.[0]).toBeGreaterThan(235);
      expect(inner?.[1]).toBeLessThan(245);
      expect(inner?.[2]).toBeLessThan(245);
    }
  });
}
