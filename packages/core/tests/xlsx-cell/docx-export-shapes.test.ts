import { describe, expect, it } from "vitest";
import type { LayoutShape } from "../../src/adapters/docx/docx-layout-types.js";
import { drawShapePathPdf } from "../../src/adapters/docx/docx-pdf-draw.js";

const box = { x: 100, y: 100, width: 80, height: 40, fill: "#ff0000" };

function drawn(shape: Partial<LayoutShape> & { shapeType: string }) {
  const cmds: string[] = [];
  drawShapePathPdf(cmds, { ...box, ...shape } as LayoutShape, 800);
  return cmds.join("\n");
}

const curves = (pdf: string) => pdf.match(/ c\b/g)?.length ?? 0;

describe("#3558 preset shapes in a PDF exported from DOCX", () => {
  it("draws an ellipse with curves and an arrow with its own outline", () => {
    expect(curves(drawn({ shapeType: "ellipse" }))).toBe(4);
    const arrow = drawn({ shapeType: "rightArrow" });
    expect(arrow.match(/ l\b/g)?.length).toBeGreaterThan(4);
    expect(arrow).not.toContain(" re ");
  });

  it("keeps a rectangle a rectangle, with its own line width", () => {
    const pdf = drawn({ shapeType: "rect", stroke: "#0000ff", strokeWidth: 3 });
    expect(pdf).toContain("1.000 0.000 0.000 rg 100.00 660.00 80.00 40.00 re f");
    expect(pdf).toContain("0.000 0.000 1.000 RG 3.00 w 100.00 660.00 80.00 40.00 re S");
  });

  it("mirrors a flipped arrow", () => {
    const xs = (pdf: string) =>
      [...pdf.matchAll(/([\d.]+) [\d.]+ [ml]\b/g)].map((m) => Number(m[1]));
    const plain = xs(drawn({ shapeType: "rightArrow" }));
    const flipped = xs(drawn({ shapeType: "rightArrow", flipH: true }));
    expect(flipped).toEqual(plain.map((x) => Number((280 - x).toFixed(2))));
  });
});
