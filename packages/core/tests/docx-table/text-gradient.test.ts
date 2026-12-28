import { describe, expect, it, vi } from "vitest";
import { parseRunStyle } from "../../src/adapters/docx/docx-table/run-style.js";
import { textGradientPaint } from "../../src/adapters/docx/docx-table/text-gradient.js";

const stop = (pos: number, color: string) =>
  `<w14:gs w14:pos="${pos}"><w14:srgbClr w14:val="${color}"/></w14:gs>`;
const fill = (inner: string) => `<w14:textFill>${inner}</w14:textFill>`;
const gradient = fill(
  `<w14:gradFill><w14:gsLst>${stop(0, "FF0000")}${stop(100000, "0000FF")}</w14:gsLst><w14:lin w14:ang="5400000"/></w14:gradFill>`,
);

describe("DOCX gradient text fill (#3720)", () => {
  it("carries the stops and direction, keeping the first colour", () => {
    const style = parseRunStyle(gradient);
    expect(style.textFillColor).toBe("#ff0000");
    expect(style.textGradient).toEqual({
      stops: [
        { at: 0, color: "#ff0000" },
        { at: 1, color: "#0000ff" },
      ],
      angle: 90,
    });
    expect(
      parseRunStyle(fill('<w14:solidFill><w14:srgbClr w14:val="FF0000"/></w14:solidFill>'))
        .textGradient,
    ).toBeUndefined();
  });

  it("paints along that direction over the run", () => {
    const addColorStop = vi.fn();
    const createLinearGradient = vi.fn(() => ({ addColorStop }));
    const ctx = { createLinearGradient } as unknown as CanvasRenderingContext2D;
    textGradientPaint(ctx, parseRunStyle(gradient).textGradient, 10, 100, 60, 20);
    const [x0, y0, x1, y1] = createLinearGradient.mock.calls[0] as unknown as number[];
    expect([x0, x1]).toEqual([expect.closeTo(40), expect.closeTo(40)]);
    expect([y0, y1]).toEqual([expect.closeTo(83), expect.closeTo(103)]);
    expect(addColorStop).toHaveBeenCalledTimes(2);
    expect(textGradientPaint(ctx, undefined, 0, 0, 1, 1)).toBeUndefined();
  });
});
