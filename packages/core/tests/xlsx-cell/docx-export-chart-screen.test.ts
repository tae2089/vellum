import { describe, expect, it } from "vitest";
import { drawChartCmdsPdf } from "../../src/adapters/docx/docx-pdf-draw.js";
import type { OoxmlChart } from "../../src/adapters/office-chart-parser.js";

const series = (values: number[], extra: object = {}) => ({
  name: "S",
  categories: ["AAA", "BBB", "CCC"],
  values,
  ...extra,
});
const box = { x: 40, y: 60, width: 320, height: 200 };

function exported(chart: OoxmlChart): string {
  const cmds: string[] = [];
  drawChartCmdsPdf(cmds, { chart, ...box }, 800, (raw) => ({ font: "/F1", literal: `(${raw})` }));
  return cmds.join("\n");
}

/** The blue bars as `[y from the page bottom, width, height]`, in drawing order. */
const bars = (pdf: string) =>
  [...pdf.matchAll(/[\d.]+ [\d.]+ [\d.]+ rg [\d.]+ ([\d.]+) ([\d.]+) ([\d.]+) re f/g)]
    .map((m) => [Number(m[1]), Number(m[2]), Number(m[3])])
    .filter(([, w = 0, h = 0]) => w > 8 && h > 8 && w < box.width && h < box.height - 40);

describe("#3472 a chart in a PDF exported from DOCX is drawn as on screen", () => {
  it("puts the first category of a horizontal bar chart at the bottom", () => {
    const drawn = bars(exported({ type: "bar", barDir: "bar", series: [series([30, 20, 10])] }));
    const [first, , last] = drawn;
    expect(drawn).toHaveLength(3);
    expect(first?.[1]).toBeGreaterThan(last?.[1] ?? 0);
    expect(first?.[0]).toBeLessThan(last?.[0] ?? 0);
  });

  it("clips a line that leaves the axis range", () => {
    const pdf = exported({
      type: "line",
      series: [series([3, 2, 1])],
      valAxis: { min: 1, max: 2 },
    });
    expect(pdf).toMatch(/q\n[\d.]+ [\d.]+ [\d.]+ [\d.]+ re W n\n[\d. ]+ RG/);
  });

  it("keeps horizontal bars horizontal beside a line on its own axis", () => {
    const pdf = exported({
      type: "bar",
      barDir: "bar",
      hasSecondaryAxis: true,
      series: [
        series([30, 20, 10], { seriesType: "bar" }),
        series([1, 2, 3], { seriesType: "line", axis: "secondary" }),
      ],
    });
    const drawn = bars(pdf);
    expect(drawn).toHaveLength(3);
    expect(drawn.every(([, w = 0, h = 0]) => w > h)).toBe(true);
  });

  it("leaves a plain column chart with upright bars inside its frame", () => {
    const pdf = exported({ type: "bar", series: [series([10, 20, 30])] });
    const drawn = bars(pdf);
    expect(drawn.map(([, , h]) => h)).toEqual(
      [...drawn.map(([, , h]) => h)].sort((a, b) => (a ?? 0) - (b ?? 0)),
    );
    for (const label of ["(AAA)", "(BBB)", "(CCC)"]) expect(pdf).toContain(label);
    expect((pdf.match(/^q$/gm) ?? []).length).toBe((pdf.match(/^Q$/gm) ?? []).length);
  });
});
