import { describe, expect, it, vi } from "vitest";
import { renderPptxSlideToCanvas } from "../../src/adapters/pptx/pptx-renderer.js";

const painted = vi.fn();
vi.mock("../../src/adapters/pptx/pptx-geometry.js", async (original) => ({
  ...(await original<object>()),
  paintPptxSlideBackgroundFill: (_ctx: unknown, box: unknown) => painted(box),
}));

describe("PPTX shape filled with the slide background #2576", () => {
  it("is painted even without a fill or outline of its own", async () => {
    const ctx = new Proxy({}, { get: () => () => {} });
    const canvas = { width: 0, height: 0, style: {}, getContext: () => ctx };
    const box = { x: 0, y: 0, width: 10, height: 10, paragraphs: [], useSlideBackground: {} };
    const slide = { textBoxes: [box], images: [], tables: [], backgroundColor: "#ffffff" };
    await renderPptxSlideToCanvas(
      slide as never,
      { slideWidthPt: 720, slideHeightPt: 405, media: new Map() } as never,
      canvas as unknown as HTMLCanvasElement,
      { scale: 1, devicePixelRatio: 1 },
      new Map(),
    );
    expect(painted).toHaveBeenCalledWith(box);
  });
});
