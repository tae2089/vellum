import { describe, expect, it } from "vitest";
import { bevelStrokes } from "../../src/adapters/docx/docx-table/border-3d.js";

describe("DOCX 3D borders (#3724)", () => {
  it("draws two tones, the dark one away from the light", () => {
    const [outer, inner] = bevelStrokes("outset", "#808080", 6, "top") ?? [];
    expect([outer?.offset, inner?.offset]).toEqual([-1.5, 1.5]);
    expect(outer && inner && outer.color > inner.color).toBe(true);
    const inset = bevelStrokes("inset", "#808080", 6, "top") ?? [];
    expect(inset.map((s) => s.color)).toEqual([inner?.color, outer?.color]);
  });

  it("swaps the tones of the outer half on the far sides", () => {
    const outer = (side: "top" | "bottom") =>
      bevelStrokes("threedemboss", "#808080", 6, side)?.find((s) =>
        side === "top" ? s.offset < 0 : s.offset > 0,
      )?.color;
    expect((outer("top") ?? "") > (outer("bottom") ?? "")).toBe(true);
  });

  it("leaves other styles to the ordinary strokes", () => {
    for (const style of ["single", "double", "apples", undefined])
      expect(bevelStrokes(style, "#808080", 6, "top")).toBeUndefined();
  });
});
