import { expect, it } from "vitest";
import { parseGraphicTable } from "../src/adapters/pptx/pptx-helpers.js";
import {
  buildPptxSlideLinks,
  parseObjectLink,
  resolvePptxSlideJumpTargets,
} from "../src/adapters/pptx/pptx-links.js";
import type { PptxSlide } from "../src/adapters/pptx/pptx-types.js";

it("maps a single linked cell run and omits links to non-visible slides #2441", () => {
  const rels = new Map([["jump", "ppt/slides/slide3.xml"]]);
  const xml = `<a:tbl><a:tblGrid><a:gridCol w="2540000"/></a:tblGrid>
  <a:tr h="635000"><a:tc><a:txBody><a:p><a:r><a:rPr><a:hlinkClick r:id="jump"/></a:rPr><a:t>Go</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl>`;
  const table = parseGraphicTable(xml, { x: 10, y: 10, width: 200, height: 50 }, undefined, rels);
  if (!table) throw new Error("Unexpected missing table");
  const slide: PptxSlide = {
    slideIndex: 0,
    title: "",
    backgroundColor: "#fff",
    textBoxes: [],
    images: [],
    tables: [table],
  };
  resolvePptxSlideJumpTargets([slide], new Map());
  expect(buildPptxSlideLinks(slide, 720, 405)).toEqual([]);
  resolvePptxSlideJumpTargets([slide], new Map([["ppt/slides/slide3.xml", 1]]));
  const links = buildPptxSlideLinks(slide, 720, 405);
  expect(links).toHaveLength(1);
  expect(links[0].destPageIndex).toBe(1);
  expect(links[0].rect.width).toBeLessThan(200 / 720);
});
it("rejects unsafe object links using the existing URL policy", () => {
  const xml = '<p:cNvPr><a:hlinkClick r:id="r1"/></p:cNvPr>';
  expect(parseObjectLink(xml, new Map([["r1", "javascript:void(0)"]]))).toEqual({});
});
