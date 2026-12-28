import { expect, test, vi } from "vitest";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

function render(settings: string) {
  const chart = parseOoxmlChartXml(
    `<c:chart><c:plotArea><c:barChart><c:ser><c:cat><c:v>North</c:v><c:v>South</c:v><c:v>West</c:v></c:cat><c:val><c:v>4</c:v><c:v>2</c:v><c:v>3</c:v></c:val>${settings}</c:ser></c:barChart><c:catAx><c:delete val="1"/></c:catAx><c:valAx><c:delete val="1"/></c:valAx></c:plotArea></c:chart>`,
  );
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    measureText: () => ({ width: 32 }),
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  });
  return ctx.fillText.mock.calls;
}

test("#2515 a point-local rich text label does not turn labels on for the rest", () => {
  const labels = render(
    '<c:dLbls><c:dLbl><c:idx val="2"/><c:tx><c:rich><a:p><a:r><a:t>Reviewed</a:t></a:r></a:p></c:rich></c:tx><c:showVal val="1"/></c:dLbl></c:dLbls>',
  );
  expect(labels.map(([text]) => text)).toEqual(["Reviewed"]);
});

test("#2515 category labels can be placed at the inside base", () => {
  const labels = render('<c:dLbls><c:showCatName val="1"/><c:dLblPos val="inBase"/></c:dLbls>');
  expect(labels.map(([text]) => text)).toEqual(["North", "South", "West"]);
  for (const [, , y] of labels) expect(y).toBeGreaterThan(260);
});
