import { describe, expect, it } from "vitest";
import { transformPptxLineRect } from "../../src/adapters/pptx/pptx-text-render.js";
import type { PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { textFrame } from "../../src/adapters/pptx/pptx-word-art.js";

const box = (flags: Partial<PptxTextBox>) =>
  ({ x: 0, y: 0, width: 200, height: 100, paragraphs: [], ...flags }) as PptxTextBox;

describe("PPTX text in a shape flipped top to bottom #2484", () => {
  it("is turned by half a turn without being mirrored", () => {
    expect(textFrame(box({ flipV: true, rot: 30 }))).toMatchObject({ rot: 210, flipV: false });
  });

  it("moves search and link areas with the glyphs", () => {
    const at = transformPptxLineRect(10, 10, 50, 20, box({ flipV: true }));
    expect(at.x).toBeCloseTo(140);
    expect(at.y).toBeCloseTo(70);
  });
});
