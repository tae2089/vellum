import { describe, expect, it } from "vitest";
import { parseBodyPr } from "../../src/adapters/pptx/pptx-text-styles.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const lines = (bodyPr: string, count: number) =>
  layoutPptxTextBoxLines(
    {
      x: 0,
      y: 0,
      width: 200,
      height: 70,
      paragraphs: Array.from({ length: count }, (_, i) => ({
        text: `line ${i}`,
        fontSize: 20,
        bold: false,
        color: "#000000",
      })),
      bodyText: parseBodyPr(bodyPr).bodyText,
    },
    (text) => text.length * 10,
  );
const painted = (bodyPr: string, count: number) =>
  lines(bodyPr, count)
    .filter((line) => !line.hidden)
    .map((line) => (line.paintRuns ?? line.runs).map((run) => run.text).join(""));

describe("PPTX vertOverflow ellipsis #3487", () => {
  const ellipsis = '<a:bodyPr vertOverflow="ellipsis"/>';

  it("ends the last line that fits with an ellipsis and keeps the text", () => {
    expect(painted(ellipsis, 5)).toEqual(["line 0", "line 1…"]);
    expect(lines(ellipsis, 5).map((line) => line.text)).toHaveLength(5);
  });

  it("leaves text that fits, and boxes without it, as they were", () => {
    expect(painted(ellipsis, 2)).toEqual(["line 0", "line 1"]);
    expect(painted("<a:bodyPr/>", 5)).toHaveLength(5);
  });
});

describe("PPTX ellipsis overflow in columns #3748", () => {
  const columns = (count: number) =>
    layoutPptxTextBoxLines(
      {
        x: 0,
        y: 0,
        width: 320,
        height: 70,
        numCol: 2,
        paragraphs: Array.from({ length: count }, (_, i) => ({
          text: `line ${i}`,
          fontSize: 20,
          bold: false,
          color: "#000000",
        })),
        bodyText: parseBodyPr('<a:bodyPr vertOverflow="ellipsis"/>').bodyText,
      },
      (text) => text.length * 10,
    );

  it("ends the last column with an ellipsis and hides what follows", () => {
    const lines = columns(7);
    expect(lines.filter((line) => !line.hidden)).toHaveLength(4);
    const last = lines.filter((line) => !line.hidden).at(-1);
    expect(last?.paintRuns?.at(-1)?.text).toBe("…");
    for (const line of lines.filter((l) => !l.hidden))
      expect(line.y + line.height).toBeLessThan(70);
  });

  it("leaves columns that fit", () => {
    expect(columns(4).every((line) => !line.hidden && !line.paintRuns)).toBe(true);
  });
});
