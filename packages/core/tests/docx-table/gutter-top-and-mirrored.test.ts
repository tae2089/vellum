import { describe, expect, it } from "vitest";
import { moveGutterToTop } from "../../src/adapters/docx/docx-table/gutter.js";
import { floatOriginX } from "../../src/adapters/docx/docx-table-float.js";
import { parseSectPr } from "../../src/adapters/docx/docx-xml.js";

const sect = '<w:sectPr><w:pgMar w:left="1440" w:top="1440" w:gutter="720"/></w:sectPr>';

describe("DOCX gutter at the top (#3451)", () => {
  it("moves the gutter from the left margin to the top one, once", () => {
    const setup = parseSectPr(sect);
    expect([setup.marginLeft, setup.marginTop]).toEqual([108, 72]);
    for (let pass = 0; pass < 2; pass++) moveGutterToTop("<w:gutterAtTop/>", [setup]);
    expect([setup.marginLeft, setup.marginTop]).toEqual([72, 108]);
  });

  it("leaves the margins without the setting", () => {
    const setup = parseSectPr(sect);
    moveGutterToTop('<w:gutterAtTop w:val="0"/>', [setup]);
    expect([setup.marginLeft, setup.marginTop]).toEqual([108, 72]);
  });
});

describe("DOCX inside and outside floating tables on mirrored pages (#3448)", () => {
  const x = (xSpec: "inside" | "outside", mirrored: boolean) =>
    floatOriginX(
      { xSpec, horzAnchor: "margin", vertAnchor: "text", xPt: 0, yPt: 0 },
      { startX: 50, contentWidth: 400, mirroredPage: () => mirrored },
      100,
    );

  it("trade sides on an even mirrored page only", () => {
    expect([x("inside", false), x("outside", false)]).toEqual([50, 350]);
    expect([x("inside", true), x("outside", true)]).toEqual([350, 50]);
  });
});
