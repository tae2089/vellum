import { describe, expect, it } from "vitest";
import {
  parsePptxRunLink,
  resolvePptxSlideJumpTargets,
} from "../../src/adapters/pptx/pptx-links.js";
import type { PptxSlide } from "../../src/adapters/pptx/pptx-types.js";

const jump = (kind: string) =>
  parsePptxRunLink(
    `<a:hlinkClick r:id="" action="ppaction://hlinkshowjump?jump=${kind}"/>`,
    new Map(),
  );
const targets = (slideAt: number) => {
  const runs = ["nextslide", "previousslide", "firstslide", "lastslide"].map((k) => ({
    ...jump(k),
  }));
  const empty = () => ({ images: [], tables: [], textBoxes: [] as unknown[] });
  const slides = [empty(), empty(), empty()];
  slides[slideAt]?.textBoxes.push({ paragraphs: [{ runs }] });
  resolvePptxSlideJumpTargets(slides as unknown as PptxSlide[], new Map());
  // The resolved run is a copy that belongs to its slide.
  const [box] = (slides as unknown as PptxSlide[])[slideAt]?.textBoxes ?? [];
  return box?.paragraphs[0]?.runs?.map((run) => run.destSlideIndex);
};

describe("PPTX slide show jump links #2826", () => {
  it("resolves relative to the slide holding the link", () => {
    expect(targets(1)).toEqual([2, 0, 0, 2]);
    expect(targets(0)).toEqual([1, undefined, 0, 2]);
    expect(targets(2)).toEqual([undefined, 1, 0, 2]);
  });

  it("ignores actions that do not move to a slide", () => {
    expect(jump("endshow")).toEqual({});
  });
});
