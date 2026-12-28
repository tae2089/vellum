import { describe, expect, it } from "vitest";
import { buildPptxSlideLinks, parsePptxRunLink } from "../../src/adapters/pptx/pptx-links.js";
import { parsePptxParagraph } from "../../src/adapters/pptx/pptx-text-parse.js";
import type { PptxSlide } from "../../src/adapters/pptx/pptx-types.js";

const rels = new Map([
  ["r1", "https://example.com/"],
  ["r2", "ppt/slides/slide2.xml"],
]);
const link = (id: string) => `<a:hlinkClick r:id="${id}" tooltip="설명 &amp; 글"/>`;

describe("PPTX link tooltips #2952", () => {
  it("reads the author's text for external and slide links", () => {
    expect(parsePptxRunLink(link("r1"), rels).tooltip).toBe("설명 & 글");
    expect(parsePptxRunLink(link("r2"), rels).tooltip).toBe("설명 & 글");
  });

  it("puts the tooltip on the page links of runs and shapes", () => {
    const paragraph = parsePptxParagraph(
      `<a:p><a:r><a:rPr>${link("r1")}</a:rPr><a:t>go</a:t></a:r></a:p>`,
      new Map(),
      1,
      new Map(),
      undefined,
      1,
      undefined,
      rels,
    );
    const slide = {
      slideIndex: 0,
      images: [{ x: 0, y: 0, width: 9, height: 9, ...parsePptxRunLink(link("r1"), rels) }],
      tables: [],
      textBoxes: [{ x: 0, y: 20, width: 200, height: 40, paragraphs: [paragraph] }],
    } as unknown as PptxSlide;
    const titles = buildPptxSlideLinks(slide, 720, 405).map((entry) => entry.tooltip);
    expect(titles).toEqual(["설명 & 글", "설명 & 글"]);
  });
});
