import { expect, test } from "vitest";
import { drawUpright } from "../../src/adapters/docx/docx-page/upright-text.js";

test("#3429 paints vertical forms while keeping upright CJK and normal Latin text", () => {
  const turns: number[] = [];
  const fake = {
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: (angle: number) => turns.push(angle),
  };
  const result: string[] = [];
  const source = "「漢字」、。ABC";
  drawUpright(fake as unknown as CanvasRenderingContext2D, source, 0, 0, 12, (piece) => {
    result.push(piece);
    return piece.length * 12;
  });
  expect(result).toEqual(["﹁", "漢", "字", "﹂", "︑", "︒", "ABC"]);
  expect(turns).toEqual(Array(6).fill(-Math.PI / 2));
});
