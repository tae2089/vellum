import type { NormalizedRect, PageTextContent } from "@vellum-sdk/core";
import type { TemplateResult } from "lit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { renderTextLayer, transformNormalizedRect } from "../src/components/text-layer.js";
import { renderedStyles } from "./element-style-fixture.js";

describe("transformNormalizedRect", () => {
  const sample: NormalizedRect = { left: 0.1, top: 0.2, width: 0.3, height: 0.1 };

  it("returns an identical copy for 0 degrees", () => {
    const out = transformNormalizedRect(sample, 0);
    expect(out).toEqual(sample);
    expect(out).not.toBe(sample);
  });

  it("rotates coordinates clockwise for 90, 180, and 270 degrees", () => {
    const r90 = transformNormalizedRect(sample, 90);
    expect(r90.left).toBeCloseTo(0.7);
    expect(r90.top).toBeCloseTo(0.1);
    expect(r90.width).toBeCloseTo(0.1);
    expect(r90.height).toBeCloseTo(0.3);

    const r180 = transformNormalizedRect(sample, 180);
    expect(r180.left).toBeCloseTo(0.6);
    expect(r180.top).toBeCloseTo(0.7);
    expect(r180.width).toBeCloseTo(0.3);
    expect(r180.height).toBeCloseTo(0.1);

    const r270 = transformNormalizedRect(sample, 270);
    expect(r270.left).toBeCloseTo(0.2);
    expect(r270.top).toBeCloseTo(0.6);
    expect(r270.width).toBeCloseTo(0.1);
    expect(r270.height).toBeCloseTo(0.3);
  });

  it("returns to original rect after four 90-degree rotations", () => {
    let rect = sample;
    for (let i = 0; i < 4; i++) {
      rect = transformNormalizedRect(rect, 90);
    }
    expect(rect.left).toBeCloseTo(sample.left);
    expect(rect.top).toBeCloseTo(sample.top);
    expect(rect.width).toBeCloseTo(sample.width);
    expect(rect.height).toBeCloseTo(sample.height);
  });
});

describe("text selection box width (#1716)", () => {
  const text = "마지막 단어";
  const rect = { left: 0.1, top: 0.2, width: 0.25, height: 0.025 };
  const content: PageTextContent = {
    pageIndex: 0,
    pageWidth: 600,
    pageHeight: 800,
    fullText: text,
    spans: [{ text, rect, fontSize: 16, charStart: 0, charEnd: text.length }],
  };
  const measureText = vi.fn();
  beforeAll(() => {
    // The layer caches its canvas context across renders.
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({ measureText }) }) });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    { measured: 300, zoom: 1, expectedScale: 0.5 },
    { measured: 75, zoom: 1, expectedScale: 2 },
    { measured: 550, zoom: 1, expectedScale: 150 / 550 },
    { measured: 1200, zoom: 1, expectedScale: 0.125 },
    { measured: 10, zoom: 1, expectedScale: 4 },
    { measured: 450, zoom: 1.5, expectedScale: 0.5 },
    { measured: 149, zoom: 1, expectedScale: 150 / 149 },
    { measured: 150, zoom: 1, expectedScale: 1 },
    { measured: 0, zoom: 1, expectedScale: 1 },
  ])("keeps the target width for $measured px at zoom $zoom", (sample) => {
    const { measured, zoom, expectedScale } = sample;
    measureText.mockReturnValue({ width: measured });
    const layer = renderTextLayer(content, zoom, 0);
    if (typeof layer === "symbol") throw new Error("Missing text layer");
    const [span] = layer.values.find(Array.isArray) as TemplateResult[];
    const [css] = renderedStyles(span);
    const width = css.width.match(/^([\d.]+)(%|px)$/);
    if (!width) throw new Error("Missing text span width");
    const pageWidth = content.pageWidth * zoom;
    const layoutWidth = Number(width[1]) * (width[2] === "%" ? pageWidth / 100 : 1);
    const scale = Number(css.transform?.match(/scaleX\(([^)]+)\)/)?.[1] ?? 1);
    expect(scale).toBeCloseTo(expectedScale, 3);
    expect(layoutWidth * scale).toBeCloseTo(rect.width * pageWidth, 2);
  });
});
