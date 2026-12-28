import { describe, expect, it } from "vitest";
import type { LayoutLine } from "../../src/adapters/docx/docx-layout-types.js";
import { drawListMarker, lineFontSize } from "../../src/adapters/docx/docx-page/list-marker.js";

const style = {
  bold: false,
  italic: false,
  underline: true,
  strike: false,
  fontSize: 30,
  color: "#ff0000",
  highlight: null,
  fontFamily: "serif",
};
const line = {
  x: 100,
  runs: [{ style: { fontSize: 11 } }],
  listMarker: "1.",
  listMarkerStyle: style,
  listMarkerOffset: 20,
} as unknown as LayoutLine;

describe("#2768 styled list markers", () => {
  it("draws the underline with the marker and sizes the baseline by it", () => {
    const calls: unknown[][] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (target, key: string) =>
        target[key] ??
        (key === "measureText"
          ? () => ({ width: 12 })
          : (...args: unknown[]) => calls.push([key, ...args])),
      set: (target, key: string, value) => {
        target[key] = value;
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
    drawListMarker(ctx, line, 50);
    expect(calls).toContainEqual(["fillText", "1.", 80, 50]);
    expect(calls.some(([name]) => name === "stroke")).toBe(true);
    expect(lineFontSize(line)).toBe(30);
  });
});
