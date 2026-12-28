import { describe, expect, it } from "vitest";
import { drawUpright } from "../../src/adapters/docx/docx-page/upright-text.js";

/** The pieces painted for a vertical run, and how many of them were turned back. */
function paint(text: string) {
  let turned = 0;
  const pieces: string[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (_, key: string) => (key === "rotate" ? () => turned++ : () => {}),
  }) as unknown as CanvasRenderingContext2D;
  drawUpright(ctx, text, 0, 0, 10, (piece) => {
    pieces.push(piece);
    return 10;
  });
  return { pieces, turned };
}

describe("#3429 punctuation in vertical lines", () => {
  it("paints the vertical form of each mark, turned back like a character", () => {
    expect(paint("「가」。")).toEqual({ pieces: ["﹁", "가", "﹂", "︒"], turned: 4 });
  });

  // Latin text and marks without a vertical form lie along the line as before.
  it("leaves other text as it was", () => {
    expect(paint("ab.ー")).toEqual({ pieces: ["ab.ー"], turned: 0 });
  });
});
