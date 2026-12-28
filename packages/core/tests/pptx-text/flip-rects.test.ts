import { describe, expect, it } from "vitest";
import { transformPptxLineRect } from "../../src/adapters/pptx/pptx-text-render.js";
import type { PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";

const box = (flags: Partial<PptxTextBox>) =>
  ({ x: 0, y: 0, width: 200, height: 100, paragraphs: [], ...flags }) as PptxTextBox;

describe("PPTX text areas in flipped shapes #2584", () => {
  it("stays on the glyphs, which are never mirrored", () => {
    const at = transformPptxLineRect(10, 10, 50, 20, box({ flipH: true }));
    expect(at).toEqual({ x: 10, y: 10, w: 50, h: 20 });
  });
});
