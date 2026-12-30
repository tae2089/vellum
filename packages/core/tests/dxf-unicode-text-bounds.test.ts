import { expect, test, vi } from "vitest";
import { computeEntityBounds, cullDxfEntities } from "../src/adapters/dxf-adapter.js";
import { type DxfTextEntity, estimateTextWidth } from "../src/adapters/dxf-text-render.js";

const text = (value: string, overrides?: Partial<DxfTextEntity>): DxfTextEntity => ({
  kind: "text",
  text: value,
  x: 0,
  y: 0,
  height: 10,
  ...overrides,
});

test("#4107 estimates one unit for BMP and supplementary CJK graphemes", () => {
  expect(estimateTextWidth(text("中"))).toBe(10.5);
  expect(estimateTextWidth(text("𠀀"))).toBe(10.5);
  expect(estimateTextWidth(text("ABC"))).toBeCloseTo(21.6);
});

test("#4107 canonical accents and ZWJ emoji do not widen the fallback estimate", () => {
  expect(estimateTextWidth(text("é"))).toBe(10.5);
  expect(estimateTextWidth(text("e\u0301"))).toBe(10.5);
  expect(estimateTextWidth(text("👩‍🔬"))).toBe(10.5);
  expect(estimateTextWidth(text("AB\ne\u0301"))).toBeCloseTo(14.4);
});

test("#4107 keeps canonical and code-point widths without Intl.Segmenter", () => {
  vi.stubGlobal("Intl", undefined);
  try {
    expect(estimateTextWidth(text("e\u0301"))).toBe(10.5);
    expect(estimateTextWidth(text("𠀀"))).toBe(10.5);
    expect(estimateTextWidth(text("xx\u0301"))).toBeCloseTo(14.4);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("#4107 rotates and culls centered text using grapheme width", () => {
  const rotated = (value: string) =>
    text(value, { x: 5, y: 8, rotationDeg: 90, hAlign: 1, vAlign: 3 });
  const bmp = rotated("中");
  const supplementary = rotated("𠀀");
  expect(computeEntityBounds(supplementary)).toEqual(computeEntityBounds(bmp));
  expect(computeEntityBounds(rotated("e\u0301"))).toEqual(computeEntityBounds(rotated("é")));
  expect(cullDxfEntities([supplementary], 4, 16, 16, 17)).toEqual([]);
});

test("#4107 two-point Aligned and Fit respect measured width and the anchor line", () => {
  const aligned = (value: string) => text(value, { hAlign: 3, x2: 30, y2: 40 });
  const fit = text("e\u0301", { hAlign: 5, x2: 30, y2: 40 });
  const measure = vi.fn(() => 0.5);
  expect(computeEntityBounds(aligned("e\u0301"))).toEqual(computeEntityBounds(aligned("é")));
  expect(computeEntityBounds(aligned("e\u0301"), measure)).toMatchObject({ minX: -80, maxY: 100 });
  expect(measure).toHaveBeenCalledWith("é");
  expect(computeEntityBounds(fit, measure)).toEqual({ minX: -8, minY: 0, maxX: 30, maxY: 46 });
});

test("#4107 measured advances drive world-space fit and culling, including narrow labels", () => {
  const entity = text("e\u0301\nWW");
  const measure = (value: string) => (value === "é" ? 0.5 : 1.2);
  expect(estimateTextWidth(entity, measure)).toBe(12);
  expect(estimateTextWidth(text("e\u0301"), measure)).toBe(5);
  expect(cullDxfEntities([entity], 13, 0, 18, 2, measure)).toEqual([]);
});
