import { expect, test } from "vitest";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";
import { renderOoxmlChartToCanvas } from "../../src/adapters/office-chart-render.js";

test("#2522 parent groups are placed below and centered across their leaf categories", () => {
  const pt = (idx: number, v: string) => `<c:pt idx="${idx}"><c:v>${v}</c:v></c:pt>`;
  const leaves = pt(0, "1Q") + pt(1, "2Q") + pt(2, "1Q") + pt(3, "2Q");
  const years = pt(0, "2025") + pt(2, "2026");
  const chart = parseOoxmlChartXml(
    `<c:barChart><c:ser><c:cat><c:multiLvlStrRef><c:multiLvlStrCache><c:lvl>${leaves}</c:lvl><c:lvl>${years}</c:lvl></c:multiLvlStrCache></c:multiLvlStrRef></c:cat><c:val><c:v>5</c:v><c:v>8</c:v><c:v>7</c:v><c:v>6</c:v></c:val></c:ser></c:barChart>`,
  );
  expect(chart.series[0]?.categories).toEqual(["1Q", "2Q", "1Q", "2Q"]);
  const labels: Array<{ text: string; x: number; y: number }> = [];
  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    stroke() {},
    moveTo() {},
    lineTo() {},
    fillRect() {},
    strokeRect() {},
    measureText: (s: string) => ({ width: s.length * 5 }),
    fillText(text: string, x: number, y: number) {
      labels.push({ text, x, y });
    },
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 450,
    height: 300,
  });
  const quarters = labels.filter(({ text }) => text.endsWith("Q"));
  const year = labels.find(({ text }) => text === "2025");
  expect(quarters).toHaveLength(4);
  expect(year?.x).toBe(((quarters[0]?.x ?? 0) + (quarters[1]?.x ?? 0)) / 2);
  expect(year?.y ?? 0).toBeGreaterThan(quarters[0]?.y ?? 0);
});
