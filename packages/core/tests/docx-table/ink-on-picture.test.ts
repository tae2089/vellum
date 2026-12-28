import { describe, expect, it } from "vitest";
import { createEmptyDocxPage } from "../../src/adapters/docx/docx-layout-extras.js";
import { lightInkOverDarkPictures } from "../../src/adapters/docx/docx-table/ink-on-picture.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";

const setup = {
  widthPt: 500,
  heightPt: 500,
  marginTop: 0,
  marginRight: 0,
  marginBottom: 0,
  marginLeft: 0,
};

/** The colours of a line over a picture and one beside it. */
function colors(value: number, page = "#000000", style = {}, fill?: string) {
  const laid = createEmptyDocxPage(0, 500, 500, setup);
  const line = (y: number) => ({
    x: 0,
    y,
    width: 100,
    height: 10,
    align: "left" as const,
    runs: [{ text: "a", x: 0, width: 100, style: { ...DEFAULT_RUN_STYLE, ...style } }],
  });
  laid.lines.push(line(20), line(300));
  laid.images.push({ mediaPath: "p", x: 0, y: 0, width: 200, height: 100, behindDoc: true });
  if (fill)
    laid.shapes.push({
      shapeType: "rect",
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      behind: true,
      fill,
    });
  lightInkOverDarkPictures(laid, new Map([["p", {} as ImageBitmap]]), page, () => value);
  return laid.lines.map((found) => found.runs[0]?.style.color);
}

const DARK = DEFAULT_RUN_STYLE.color;

describe("DOCX text over a dark picture on a dark page (#3719)", () => {
  it("is light, and only there", () => {
    expect(colors(0.1)).toEqual(["#ffffff", DARK]);
  });

  it("stays dark over a light picture or a fill between, and on a white page", () => {
    expect(colors(0.8)).toEqual([DARK, DARK]);
    expect(colors(0.1, "#000000", {}, "#eeeeee")).toEqual([DARK, DARK]);
    expect(colors(0.1, "#ffffff")).toEqual([DARK, DARK]);
  });

  it("never changes a colour the author chose", () => {
    expect(colors(0.1, "#000000", { color: "#ff0000" })).toEqual(["#ff0000", "#ff0000"]);
  });
});
