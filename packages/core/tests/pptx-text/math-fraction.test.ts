import { describe, expect, it } from "vitest";
import { parsePptxParagraph } from "../../src/adapters/pptx/pptx-text-parse.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const r = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const fraction = `<a14:m><m:oMath>${r("x=")}<m:f><m:num>${r("a+b")}</m:num><m:den>${r("c")}</m:den></m:f></m:oMath></a14:m>`;
const parse = (body: string) =>
  parsePptxParagraph(`<a:p>${body}</a:p>`, new Map(), 1, new Map(), () => ({}), 1);
const layout = (body: string, width = 400) => {
  const paragraph = parse(body);
  return layoutPptxTextBoxLines(
    { x: 0, y: 0, width, height: 200, paragraphs: paragraph ? [paragraph] : [] },
    (text, size) => text.length * size * 0.5,
  );
};

describe("PPTX stacked fraction #3406", () => {
  it("keeps the linear text and carries the stacked form", () => {
    const paragraph = parse(fraction);
    expect(paragraph?.text).toContain("((a+b)/c)");
    expect(paragraph?.runs?.[0]).toHaveProperty("math");
  });

  it("stays one piece and makes its line taller", () => {
    const [line, ...rest] = layout(fraction, 40);
    expect(rest).toHaveLength(0);
    const plain = layout(`<a:r><a:t>x=(a+b)/(c)</a:t></a:r>`);
    expect(line?.height).toBeGreaterThan(plain[0]?.height ?? 0);
    expect(line?.width).toBeLessThan(plain[0]?.width ?? 0);
  });

  it("leaves a formula without a fraction as text", () => {
    const paragraph = parse(`<a14:m><m:oMath>${r("y=2x")}</m:oMath></a14:m>`);
    expect(paragraph?.runs?.[0]).not.toHaveProperty("math");
    expect(paragraph?.text).toBe("y=2x");
  });
});

describe("search inside a stacked fraction #3406", () => {
  it("marks the whole formula", async () => {
    const { buildPptxSlideSpans } = await import("../../src/adapters/pptx/pptx-slide-spans.js");
    const { searchRects } = await import("../../src/adapters/office-search-widths.js");
    const paragraph = parse(fraction);
    const slide = {
      textBoxes: [{ x: 0, y: 0, width: 400, height: 100, paragraphs: [paragraph] }],
      tables: [],
      charts: [],
    } as never;
    const [span] = buildPptxSlideSpans(slide, 720, 540).spans;
    const areas = span ? searchRects(span, 4, 5) : [];
    expect(areas).toHaveLength(1);
    const covered = areas.reduce((sum, area) => sum + area.width, 0);
    expect(covered).toBeCloseTo(span?.rect.width ?? 0, 3);
  });
});
