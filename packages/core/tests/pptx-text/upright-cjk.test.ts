import { describe, expect, it } from "vitest";
import { drawPptxBoxTextLines } from "../../src/adapters/pptx/pptx-text-render.js";
import type { PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";

const rotations = (vert: string, text: string) => {
  const turns: number[] = [];
  const ctx = new Proxy(
    { rotate: (angle: number) => turns.push(angle), measureText: () => ({ width: 10 }) },
    { get: (target, key) => Reflect.get(target, key) ?? (() => {}) },
  ) as unknown as CanvasRenderingContext2D;
  const paragraph = { text, fontSize: 10, bold: false, color: "#000000", align: "left" };
  const box = { x: 0, y: 0, width: 100, height: 100, vert, paragraphs: [paragraph] };
  drawPptxBoxTextLines(ctx, box as PptxTextBox, "sans-serif");
  return turns.filter((angle) => angle < 0).length;
};

describe("PPTX East Asian vertical text #2821", () => {
  it("keeps Hangul and Han upright in eaVert only", () => {
    expect(rotations("eaVert", "가漢A1")).toBe(2);
    expect(rotations("vert", "가漢A1")).toBe(0);
  });

  it("leaves brackets lying with the line", () => {
    expect(rotations("eaVert", "「」")).toBe(0);
  });
});
