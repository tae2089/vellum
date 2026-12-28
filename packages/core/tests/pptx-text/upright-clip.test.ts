import { describe, expect, it } from "vitest";
import { drawPptxBoxTextLines } from "../../src/adapters/pptx/pptx-text-render.js";
import { parseBodyPr } from "../../src/adapters/pptx/pptx-text-styles.js";
import type { PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";

/** The clip rectangle and the painted baselines of an upright box. */
const painted = (rot: number, overflow: string) => {
  const rects: number[][] = [];
  const baselines: number[] = [];
  const ctx = new Proxy(
    {
      measureText: () => ({ width: 10 }),
      rect: (...args: number[]) => rects.push(args),
      fillText: (_text: string, _x: number, y: number) => baselines.push(y),
    },
    { get: (target, key) => Reflect.get(target, key) ?? (() => {}) },
  ) as unknown as CanvasRenderingContext2D;
  const paragraph = { text: "a", fontSize: 10, bold: false, color: "#000000", align: "left" };
  const box = {
    x: 100,
    y: 100,
    width: 200,
    height: 40,
    rot,
    paragraphs: [paragraph],
    ...parseBodyPr(`<a:bodyPr upright="1" vertOverflow="${overflow}"/>`),
  };
  drawPptxBoxTextLines(ctx, box as PptxTextBox, "sans-serif");
  return { rects, baselines };
};

describe("PPTX upright text with vertOverflow #2483", () => {
  it.each([0, 90, 180, 270])("is inside the clip after turning %i degrees", (rot) => {
    const { rects, baselines } = painted(rot, "clip");
    const [, top = 0, , height = 0] = rects[0] ?? [];
    expect(baselines).toHaveLength(1);
    expect(baselines[0]).toBeGreaterThan(top);
    expect(baselines[0]).toBeLessThanOrEqual(top + height);
  });

  it.each([0, 90, 180, 270])("is not clipped for ellipsis at %i degrees", (rot) => {
    const { rects, baselines } = painted(rot, "ellipsis");
    expect(rects).toEqual([]);
    expect(baselines).toHaveLength(1);
  });
});
