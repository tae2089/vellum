import { describe, expect, it } from "vitest";
import { pushImagePdf } from "../../src/adapters/docx/docx-pdf-draw.js";

const box = { x: 100, y: 100, width: 100, height: 50, mediaPath: "m" };

function drawn(pictureStyle?: object) {
  const cmds: string[] = [];
  pushImagePdf(cmds, { ...box, pictureStyle }, 800, new Map([["m", "Im1"]]), (s) => s);
  return cmds.join("\n");
}

describe("#3557 a picture with effects in a PDF exported from DOCX", () => {
  it("shows only the part a crop keeps, clipped to the box", () => {
    const pdf = drawn({ crop: { l: 0.5, t: 0, r: 0, b: 0 } });
    expect(pdf).toContain("100.00 650.00 100.00 50.00 re W n");
    // Twice as wide, its right half over the box.
    expect(pdf).toContain("q 200.00 0 0 50.00 0.00 650.00 cm /Im1 Do Q");
  });

  it("turns and flips about the middle of the box", () => {
    expect(drawn({ rot: 90 })).toContain("0.0000 -1.0000 1.0000 0.0000 -525.00 825.00 cm");
    expect(drawn({ flipH: true })).toContain("-1.0000 0.0000 0.0000 1.0000 300.00 0.00 cm");
  });

  it("outlines it, and leaves a plain picture alone", () => {
    expect(drawn({ border: { color: "#ff0000", width: 2 } })).toContain(
      "1.000 0.000 0.000 RG 2.00 w 100.00 650.00 100.00 50.00 re S",
    );
    expect(drawn()).toBe("q\nq 100.00 0 0 50.00 100.00 650.00 cm /Im1 Do Q\nQ");
  });
});
