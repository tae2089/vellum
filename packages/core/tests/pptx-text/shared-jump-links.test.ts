import { describe, expect, it } from "vitest";
import { resolvePptxSlideJumpTargets } from "../../src/adapters/pptx/pptx-links.js";
import type { PptxSlide } from "../../src/adapters/pptx/pptx-types.js";

/** One object of each kind, shared by every slide as cached master and layout shapes are. */
const deck = (jump: string) => {
  const link = () => ({ destSlidePath: `jump:${jump}` });
  const shape = { ...link(), paragraphs: [{ runs: [link()] }] };
  const image = link();
  const cell = { paragraphs: [{ runs: [link()] }] };
  const slides = [0, 1, 2].map(() => ({
    textBoxes: [shape],
    images: [image],
    tables: [{ cells: [[cell]] }],
  })) as unknown as PptxSlide[];
  return { slides, shared: { shape, image, cell } };
};
const destinations = (slides: PptxSlide[]) =>
  slides.map((slide) => [
    slide.textBoxes[0]?.destSlideIndex,
    slide.textBoxes[0]?.paragraphs[0]?.runs?.[0]?.destSlideIndex,
    slide.images[0]?.destSlideIndex,
    (slide.tables[0]?.cells?.[0]?.[0] as unknown as PptxSlide["textBoxes"][number])?.paragraphs[0]
      ?.runs?.[0]?.destSlideIndex,
  ]);
const four = (value: number | undefined) => [value, value, value, value];

describe("PPTX show jumps on shapes shared by slides #2826", () => {
  it.each([
    ["nextslide", [1, 2, undefined]],
    ["previousslide", [undefined, 0, 1]],
    ["firstslide", [0, 0, 0]],
    ["lastslide", [2, 2, 2]],
  ])("resolves %s for the slide that shows the shape", (jump, expected) => {
    const { slides, shared } = deck(jump);
    resolvePptxSlideJumpTargets(slides, new Map());
    expect(destinations(slides)).toEqual(expected.map(four));
    expect(shared.shape).not.toHaveProperty("destSlideIndex");
    expect(shared.image).not.toHaveProperty("destSlideIndex");
    expect(shared.cell.paragraphs[0]?.runs[0]).not.toHaveProperty("destSlideIndex");
  });
});
