import { describe, expect, it } from "vitest";
import { fillXlsxCellBackground } from "../../src/adapters/xlsx/xlsx-cell-style-draw.js";
import { parseXlsxStyles } from "../../src/adapters/xlsx/xlsx-format.js";

const styles = (attrs: string) =>
  parseXlsxStyles(
    `<styleSheet><fills><fill><gradientFill ${attrs}><stop position="0"><color rgb="FFFF0000"/></stop><stop position="1"><color rgb="FF0000FF"/></stop></gradientFill></fill></fills><cellXfs><xf fillId="0"/></cellXfs></styleSheet>`,
  ).xfs[0];

/** The linear gradients drawn for a 100×40 cell, as `x0,y0,x1,y1`. */
function gradients(attrs: string) {
  const drawn: string[] = [];
  const ctx = {
    fillStyle: "",
    createLinearGradient: (...at: number[]) => {
      drawn.push(at.join());
      return { addColorStop() {} };
    },
    fillRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {},
  };
  fillXlsxCellBackground(
    ctx as unknown as CanvasRenderingContext2D,
    { x: 0, y: 0, w: 100, h: 40 },
    styles(attrs) ?? {},
  );
  return drawn;
}

describe("#2944 path gradient fills", () => {
  it("run from the inner rectangle out to each edge", () => {
    expect(gradients('type="path" left="0.5" right="0.5" top="0.5" bottom="0.5"')).toEqual([
      "0,20,0,0",
      "50,0,100,0",
      "0,20,0,40",
      "50,0,0,0",
    ]);
  });
  it("skip the side the inner rectangle already touches", () => {
    // Inner corner at the top left: colour flows right and down only.
    expect(gradients('type="path"')).toEqual(["0,0,100,0", "0,0,0,40"]);
  });
  it("leave linear gradients as they were", () => {
    expect(gradients('degree="0"')).toEqual(["0,20,100,20"]);
  });
});
