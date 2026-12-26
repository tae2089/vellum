import { afterEach, describe, expect, it, vi } from "vitest";
import { rasterizeUnicodeAnnotText } from "../src/worker/pdfium-annot-text-raster.js";

const page = { width: 2384, height: 1684 };
const fontSize = 48;
const color = { r: 20, g: 80, b: 130, a: 255 };

function render(widthPt: number, heightPt: number, text: string) {
  const construct = vi.fn();
  const ctx = {
    font: "",
    clearRect: vi.fn(),
    fillText: vi.fn((_text: string, _x: number, _y: number) => {}),
    // Every Korean syllable in the sample advances by one em. The canvas font
    // determines the advance so an incorrectly scaled font changes wrapping.
    measureText(value: string) {
      return { width: [...value].length * fontPixels(this.font) };
    },
    // Only the requested bounds matter here. Avoid allocating an A1 bitmap.
    getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([20, 80, 130, 255]) })),
  };
  class Canvas {
    constructor(width: number, height: number) {
      construct(width, height);
    }
    getContext(type: string) {
      return type === "2d" ? ctx : null;
    }
  }
  vi.stubGlobal("OffscreenCanvas", Canvas);
  const box = { left: 32, bottom: 48, right: 32 + widthPt, top: 48 + heightPt };
  const result = rasterizeUnicodeAnnotText(text, box, color, fontSize, color.a);
  if (!result) throw new Error("Expected a rasterized text annotation");
  const { width, height } = result;
  expect(construct).toHaveBeenCalledExactlyOnceWith(width, height);
  expect(ctx.clearRect).toHaveBeenCalledExactlyOnceWith(0, 0, width, height);
  expect(ctx.getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, width, height);
  return { result, draws: ctx.fillText.mock.calls, size: fontPixels(ctx.font) };
}

function fontPixels(font: string) {
  const match = /^600 ([\d.]+)px\s/.exec(font);
  if (!match) throw new Error("Expected a semibold font with a pixel size");
  return Number(match[1]);
}

afterEach(() => vi.unstubAllGlobals());

describe("flattened Korean annotation scale (#1538)", () => {
  it.each([
    { name: "40% width", w: page.width * 0.4, h: 240, columns: 19 },
    { name: "85% width", w: page.width * 0.85, h: 240, columns: 42 },
    { name: "80% height", w: page.width * 0.4, h: page.height * 0.8, columns: 19 },
    { name: "exact 1024 pt width", w: 1024, h: 240, columns: 21 },
    { name: "just over 1024 pt width", w: 1024.5, h: 240, columns: 21 },
    { name: "both axes capped, wider", w: page.width * 0.85, h: page.height * 0.8, columns: 42 },
    { name: "both axes capped, taller", w: 1080, h: page.height * 0.8, columns: 22 },
  ])("uses one scale for a 48 pt label at $name", ({ w, h, columns }) => {
    const sentence = "가나다라마바사아자차카타파하".repeat(4).slice(0, columns + 2);
    const { result, draws, size } = render(w, h, `${sentence}\n끝줄`);
    const scale = Math.min(2, 2048 / Math.max(w, h));
    expect(result.width).toBe(Math.round(w * scale));
    expect(result.height).toBe(Math.round(h * scale));
    expect(size).toBeCloseTo(fontSize * scale, 5);
    // Placing the image back into the PDF box must preserve both dimensions
    // of an em, allowing at most half a pixel of canvas rounding per axis.
    for (const [points, pixels] of [
      [w, result.width],
      [h, result.height],
    ]) {
      const em = (size * points) / pixels;
      expect(Math.abs(em - fontSize)).toBeLessThanOrEqual(fontSize / (2 * pixels) + 1e-6);
    }
    expect(result.truncated).toBe(false);
    expect(draws.map(([value]) => value)).toEqual([
      sentence.slice(0, columns),
      sentence.slice(columns),
      "끝줄",
    ]);
    for (const draw of draws) {
      expect(draw).toHaveLength(3); // No fillText maxWidth squeezing.
      expect(draw[1]).toBeCloseTo(2 * scale, 5);
    }
    expect(draws[0][2]).toBeCloseTo(2 * scale, 5);
    // The 125 px baseline interval at 2x is 62.5 pt at every resolution.
    const lineHeight = draws[1][2] - draws[0][2];
    expect(lineHeight / scale).toBeCloseTo(62.5, 5);
    expect(draws[2][2] - draws[1][2]).toBeCloseTo(lineHeight, 5);
  });

  it("preserves the minimum layout area for boxes smaller than the text padding", () => {
    const { result, draws } = render(1, 2, "한");
    expect([result.width, result.height]).toEqual([32, 32]);
    expect(draws).toEqual([["한", 4, 4]]);
  });

  it("keeps two complete baselines and a truncation marker in a wide, short box", () => {
    const { result, draws } = render(page.width * 0.85, 140, "첫째\n둘째\n셋째");
    expect(result.truncated).toBe(true);
    expect(draws.map(([value]) => value)).toEqual(["첫째", "둘째…"]);
  });
});
