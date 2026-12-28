import { expect, test, vi } from "vitest";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

test("#2523 preserves title paragraphs and wraps a long title to plot width", () => {
  const xml =
    '<c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>A particularly long title for quarterly figures</a:t></a:r></a:p><a:p><a:r><a:t>(units)</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:ser><c:val><c:v>2</c:v></c:val></c:ser></c:barChart><c:catAx><c:delete val="1"/></c:catAx><c:valAx><c:delete val="1"/></c:valAx></c:plotArea></c:chart>';
  const chart = parseOoxmlChartXml(xml);
  expect(chart.title).toContain("figures\n(units)");
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    fillText: vi.fn(),
    measureText: (s: string) => ({ width: s.length * 7 }),
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 230,
    height: 180,
  });
  const headings = ctx.fillText.mock.calls;
  expect(headings.length).toBeGreaterThan(2);
  expect(headings.at(-1)?.[0]).toBe("(units)");
  for (const [heading] of headings) expect(ctx.measureText(heading).width).toBeLessThanOrEqual(214);
  expect(ctx.fillRect.mock.calls[1]?.[1]).toBeGreaterThan(headings.at(-1)?.[2] ?? 0);
});
