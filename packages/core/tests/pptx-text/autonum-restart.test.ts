import { describe, expect, it } from "vitest";
import { parsePptxParagraph } from "../../src/adapters/pptx/pptx-text-parse.js";

const markers = (starts: Array<number | undefined>, levels?: number[]) => {
  const counters = new Map<string, number>();
  return starts.map((start, i) => {
    const at = start === undefined ? "" : ` startAt="${start}"`;
    const xml = `<a:p><a:pPr lvl="${levels?.[i] ?? 0}"><a:buAutoNum type="arabicPeriod"${at}/></a:pPr><a:r><a:t>x</a:t></a:r></a:p>`;
    return parsePptxParagraph(xml, new Map(), 1, counters)?.listMarker;
  });
};

describe("PPTX startAt changed inside a list #2812", () => {
  it("restarts where the start value changes", () => {
    expect(markers([undefined, undefined, 10, 10])).toEqual(["1.", "2.", "10.", "11."]);
    expect(markers([5, 5, 1, 1])).toEqual(["5.", "6.", "1.", "2."]);
  });

  it("keeps counting when the value is repeated or left out", () => {
    expect(markers([10, 10, undefined, 10])).toEqual(["10.", "11.", "12.", "13."]);
    expect(markers([undefined, 1])).toEqual(["1.", "2."]);
  });

  it("keeps the parent start across a nested list", () => {
    expect(markers([3, 7, 3], [0, 1, 0])).toEqual(["3.", "7.", "4."]);
  });
});
