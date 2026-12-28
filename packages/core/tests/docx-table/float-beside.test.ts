import { describe, expect, it } from "vitest";
import { clearOfFloats } from "../../src/adapters/docx/docx-table-float.js";

const area = { startX: 50, contentWidth: 400 };
const rect = (x: number, width: number) => ({ x, y: 96, width, height: 48 });
const at = (x: number, width: number, taken: ReturnType<typeof rect>[]) =>
  clearOfFloats(100, { x, width, height: 20 }, taken, area);

describe("DOCX floating tables that may not overlap (#3415)", () => {
  it("go beside the other one where there is room", () => {
    expect(at(50, 100, [rect(44, 112)])).toEqual({ x: 162, y: 100 });
    // Nothing to the right: the left side.
    expect(at(350, 100, [rect(344, 112)])).toEqual({ x: 238, y: 100 });
  });

  it("go under when neither side has room, and stay when nothing is in the way", () => {
    expect(at(50, 300, [rect(44, 312)])).toEqual({ x: 50, y: 144 });
    expect(at(50, 100, [rect(300, 100)])).toEqual({ x: 50, y: 100 });
    // The gap beside the first is taken by a second one.
    expect(at(50, 250, [rect(44, 112), rect(200, 250)])).toEqual({ x: 50, y: 144 });
  });
});
