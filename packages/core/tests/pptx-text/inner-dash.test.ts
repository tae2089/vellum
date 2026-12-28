import { describe, expect, it, vi } from "vitest";
import { renderPptxSlideToCanvas } from "../../src/adapters/pptx/pptx-renderer.js";

// An inward-aligned outline is painted twice as wide and clipped to its inner half.
vi.mock("../../src/adapters/pptx/pptx-geometry.js", async (original) => ({
  ...(await original<object>()),
  withPptxStrokeGeometry: (_ctx: unknown, _box: unknown, draw: (scale: number) => void) => draw(2),
}));

describe("PPTX dashes of an inward outline #2615", () => {
  it("keeps the dash length of the authored width", async () => {
    const dashes: number[][] = [];
    const ctx = new Proxy(
      { setLineDash: (pattern: number[]) => dashes.push(pattern) },
      { get: (target, key) => Reflect.get(target, key) ?? (() => {}) },
    );
    const canvas = { width: 0, height: 0, style: {}, getContext: () => ctx };
    const box = {
      x: 0,
      y: 0,
      width: 100,
      height: 50,
      paragraphs: [],
      strokeColor: "#000000",
      strokeWidth: 4,
      dashStyle: "dash",
    };
    const slide = { textBoxes: [box], images: [], tables: [], backgroundColor: "#ffffff" };
    await renderPptxSlideToCanvas(
      slide as never,
      { slideWidthPt: 720, slideHeightPt: 405, media: new Map() } as never,
      canvas as unknown as HTMLCanvasElement,
      { scale: 1, devicePixelRatio: 1 },
      new Map(),
    );
    expect(dashes).toEqual([[20, 12]]);
  });
});
