import { describe, expect, it, vi } from "vitest";
import { drawMultilineText, wrapTextLines } from "../src/controllers/print-annotation-shapes.js";

describe("Batch C — Print annotation text wrapping (#729)", () => {
  it("wraps 100-char English text in a 30%-width box without horizontal compression", () => {
    const text =
      "This is a very long annotation text without manual line breaks written to verify proper print wrapping.";
    // Simple deterministic measure: 6px per ASCII char, 12px per non-ASCII char.
    const measure = (s: string) =>
      Array.from(s).reduce((sum, ch) => sum + ((ch.codePointAt(0) ?? 0) > 127 ? 12 : 6), 0);
    const maxWidth = 180; // ~30% of 600px page width

    const lines = wrapTextLines(measure, text, maxWidth);
    expect(lines.length).toBeGreaterThanOrEqual(4);
    for (const line of lines) {
      expect(measure(line)).toBeLessThanOrEqual(maxWidth);
    }

    const fillText = vi.fn();
    const ctx = {
      measureText: (s: string) => ({ width: measure(s) }),
      fillText,
      textBaseline: "alphabetic",
    } as unknown as CanvasRenderingContext2D;
    drawMultilineText(ctx, text, 10, 20, maxWidth, 12);

    expect(fillText).toHaveBeenCalledTimes(lines.length);
    for (const call of fillText.mock.calls) {
      // Must NOT pass a 4th maxWidth argument that horizontally squishes text.
      expect(call).toHaveLength(3);
    }
  });

  it("wraps unspaced long Korean text character-by-character and preserves explicit newlines", () => {
    const measure = (s: string) =>
      Array.from(s).reduce((sum, ch) => sum + ((ch.codePointAt(0) ?? 0) > 127 ? 12 : 6), 0);
    const korean = "가나다라마바사아자차카타파하가나다라마바사아자차카타파하";
    const lines = wrapTextLines(measure, `${korean}\n\n둘째문단`, 96);
    expect(lines.length).toBeGreaterThanOrEqual(5);
    expect(lines.at(-1)).toBe("둘째문단");
    expect(lines.at(-2)).toBe("");
    for (const line of lines) {
      expect(measure(line)).toBeLessThanOrEqual(96);
    }
  });
});
