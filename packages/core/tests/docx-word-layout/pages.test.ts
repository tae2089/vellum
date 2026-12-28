import { describe, expect, it } from "vitest";
import {
  BREAK,
  block,
  fill,
  lay,
  linesOf,
  NEW_PAGE,
  p,
  section,
  spread,
  topOf,
} from "./fixture.js";

const emptySection = `<w:p><w:pPr>${section()}</w:pPr></w:p>`;

describe("#3722 pages break where Word breaks them", () => {
  it("fits 55 lines of 11pt Arial on an A4 page", async () => {
    expect(spread((await lay(fill("n", 60))).pages, "n")).toEqual([55, 5]);
  });

  it("keeps the larger of two spaces between paragraphs, unless the document adds them", async () => {
    const spaced = (text: string, xml: string) => p(text).replace(/<w:spacing[^>]*>/, xml);
    const body =
      spaced("a", '<w:spacing w:after="200"/>') +
      spaced("b", '<w:spacing w:before="280" w:after="0"/>');
    const gap = async (settings?: string) => {
      const [page] = (await lay(body, { settings })).pages;
      return topOf(page, "b") - topOf(page, "a");
    };
    expect(await gap()).toBeCloseTo(12.65 + 14, 1);
    expect(await gap("<w:compat><w:doNotUseHTMLParagraphAutoSpacing/></w:compat>")).toBeCloseTo(
      12.65 + 24,
      1,
    );
  });

  it("drops the space before a paragraph at the top of a later page", async () => {
    const spaced = p("k", NEW_PAGE).replace(/<w:spacing[^>]*>/, '<w:spacing w:before="400"/>');
    expect(topOf((await lay(p("a") + spaced)).pages[1], "k")).toBe(72);
  });

  // [lines of the paragraph, lines left on the page, lines Word leaves there]
  it.each([
    [2, 1, 0],
    [3, 2, 0],
    [4, 1, 0],
    [4, 2, 2],
    [4, 3, 2],
    [5, 3, 3],
    [5, 4, 3],
  ])("a paragraph of %i lines with room for %i leaves %i", async (count, room, stays) => {
    const { pages } = await lay(fill("f", 55 - room) + block("x", count));
    expect(spread(pages, "x")).toEqual([stays, count - stays]);
  });

  it("lets single lines stand with widowControl off", async () => {
    const off = '<w:widowControl w:val="0"/>';
    expect(spread((await lay(fill("f", 54) + block("x", 4, off))).pages, "x")).toEqual([1, 3]);
  });

  it("makes no page of its own for the empty paragraph of a section break", async () => {
    expect((await lay(p("a") + BREAK + emptySection + p("b"))).pages).toHaveLength(2);
    expect((await lay(fill("c", 55) + emptySection + p("d"))).pages).toHaveLength(2);
    // One more empty paragraph does need the page.
    expect((await lay(p("a") + BREAK + p("") + emptySection + p("b"))).pages).toHaveLength(3);
  });

  it("starts the body below the header, empty paragraphs and all", async () => {
    const margins = { top: 340, bottom: 340, header: 720, footer: 720 };
    const top = async (extra: object) =>
      topOf((await lay(fill("n", 80), { margins, ...extra })).pages[0], "n0");
    expect(await top({})).toBe(17);
    expect(await top({ header: p("") })).toBeCloseTo(36 + 11.5, 0);
    expect(await top({ header: p("h1") + p("h2") })).toBeCloseTo(36 + 25.3, 1);
  });

  it("ends the body above the footer and takes a distance of zero as stated", async () => {
    const count = async (footer: number) => {
      const margins = { top: 340, bottom: 340, header: 720, footer };
      const { pages } = await lay(fill("n", 80), { margins, footer: p("foot") });
      return spread(pages, "n")[0];
    };
    expect(await count(720)).toBe(61);
    expect(await count(0)).toBe(63);
  });

  it("moves a full-width box without room to the next page with its paragraph", async () => {
    const box = (height: number) =>
      `<w:p><w:r><w:drawing><wp:anchor><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>12700</wp:posOffset></wp:positionV><wp:extent cx="${451 * 12700}" cy="${height * 12700}"/><wp:wrapSquare wrapText="bothSides"/><a:graphic><a:graphicData><wps:wsp><wps:spPr><a:prstGeom prst="rect"/></wps:spPr><wps:txbx><w:txbxContent>${p("inside")}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p>`;
    const { pages } = await lay(fill("f", 40) + box(300) + p("after"));
    const at = pages.findIndex((page) => page.shapes.length);
    const shape = pages[at]?.shapes[0];
    expect(at).toBe(1);
    expect((shape?.y ?? 0) + (shape?.height ?? 0)).toBeLessThan(842);
    expect(linesOf(pages[0]).some(({ text }) => text === "after")).toBe(false);
  });
});
