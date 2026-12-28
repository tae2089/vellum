import { describe, expect, it } from "vitest";
import type { LayoutShape } from "../../src/adapters/docx/docx-layout-types.js";
import { drawShapePathPdf } from "../../src/adapters/docx/docx-pdf-draw.js";

const box = { x: 100, y: 100, width: 100, height: 40, shapeType: "rect" };
const gradient = {
  angleDeg: 0,
  stops: [
    { pos: 0, color: "#ff0000" },
    { pos: 1, color: "#0000ff" },
  ],
};

function drawn(extra: object) {
  const cmds: string[] = [];
  drawShapePathPdf(cmds, { ...box, ...extra } as LayoutShape, 800);
  return cmds.join("\n");
}

describe("#3753 a gradient shape in a PDF exported from DOCX", () => {
  it("is painted in bands from the first colour to the last, inside the shape", () => {
    const pdf = drawn({ gradient });
    expect(pdf).toMatch(/q .* re W n/);
    const bands = [...pdf.matchAll(/([\d.]+) 0\.000 ([\d.]+) rg/g)].map((m) => Number(m[1]));
    expect(bands.length).toBeGreaterThan(40);
    expect(bands[0]).toBeGreaterThan(0.98);
    expect(bands.at(-1)).toBeLessThan(0.02);
  });

  it("leaves a plain fill as one operation", () => {
    expect(drawn({ fill: "#ff0000" })).toBe("1.000 0.000 0.000 rg 100.00 660.00 100.00 40.00 re f");
  });
});
