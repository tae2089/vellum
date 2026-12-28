import { describe, expect, it } from "vitest";
import type { PptxParagraph, PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const measure = (text: string) => text.length * 10;
const box = (align: PptxParagraph["align"], text = "aaaa bbbb cccc dddd eeee"): PptxTextBox => ({
  x: 0,
  y: 0,
  width: 114.4,
  height: 200,
  insets: { left: 7.2, top: 0, right: 7.2, bottom: 0 },
  paragraphs: [{ text, fontSize: 10, bold: false, color: "#000000", align }],
});
const visibleEnd = (line: { x: number; runs: unknown; text: string }) =>
  line.x + measure(line.text.trimEnd());

describe("PPTX trailing space of a wrapped line #2886", () => {
  it("ends every right-aligned line at the same edge", () => {
    const lines = layoutPptxTextBoxLines(box("right"), measure);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(visibleEnd(line)).toBeCloseTo(107.2);
  });

  it("centers the visible text of wrapped lines", () => {
    for (const line of layoutPptxTextBoxLines(box("center"), measure)) {
      expect(line.x - 7.2).toBeCloseTo(107.2 - visibleEnd(line));
    }
  });

  it("justifies to the last visible character", () => {
    const [first] = layoutPptxTextBoxLines(box("justify"), measure);
    expect(first?.width).toBe(measure(first?.text.trimEnd() ?? ""));
  });

  it("does not give a distributed slot to the trailing space", () => {
    const [first] = layoutPptxTextBoxLines(box("distributed"), measure);
    const last = first?.runs.filter((run) => run.text !== " ").at(-1);
    expect((first?.x ?? 0) + (last?.x ?? 0) + (last?.width ?? 0)).toBeCloseTo(107.2);
  });
});
