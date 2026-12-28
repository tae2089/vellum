import { expect, it } from "vitest";
import { applyPptxPathFill } from "../../src/adapters/pptx/pptx-geometry.js";

it("#2493 custom path tone changes local paint without mutating source or opacity", () => {
  const box = {
    x: 0,
    y: 0,
    width: 80,
    height: 80,
    paragraphs: [],
    fillColor: "rgba(100, 100, 100, 0.5)",
    fillGradient: { angleDeg: 0, stops: [{ pos: 0, color: "#ffffff" }] },
  };
  expect(applyPptxPathFill(box, "norm")).toBe(box);
  const dark = applyPptxPathFill(box, "darken");
  const light = applyPptxPathFill(box, "lighten");
  expect(dark.fillColor).toMatch(/^rgba\(\d{2}, \d{2}, \d{2}, 0\.5\)$/);
  expect(light.fillColor).toMatch(/^rgba\(1\d{2}, 1\d{2}, 1\d{2}, 0\.5\)$/);
  expect(dark.fillGradient?.stops[0]?.color).not.toBe("#ffffff");
  expect(box.fillGradient.stops[0]?.color).toBe("#ffffff");
  expect(box.fillColor).toBe("rgba(100, 100, 100, 0.5)");
});
