import { describe, expect, it } from "vitest";
import type { DocxLayoutPage, LayoutLine } from "../../src/adapters/docx/docx-layout-types.js";
import { exportDocxLayoutToPdf } from "../../src/adapters/docx/docx-pdf-export.js";
import type { DocxParsedDocument } from "../../src/adapters/docx/docx-types.js";
import { decodeRawLatin1 } from "../../src/pdf-raw-latin1.js";

const style = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  fontSize: 10,
  color: "#000000",
  highlight: null,
  fontFamily: "sans-serif",
};
const line = (text: string, y: number): LayoutLine => ({
  x: 72,
  y,
  width: 400,
  height: 14,
  align: "left",
  runs: [{ text, x: 0, width: 60, style }],
});
const image = (x: number, extra: object) => ({
  mediaPath: "word/media/none.png",
  x,
  y: 0,
  width: 10,
  height: 10,
  ...extra,
});

describe("#2511 the order of pictures and header text in an exported PDF", () => {
  it("paints floating header pictures, header, behind pictures, body, then the rest", async () => {
    const page = {
      pageIndex: 0,
      width: 595,
      height: 842,
      lines: [line("BODY", 100)],
      headerFooter: [line("HEADER", 36)],
      cells: [],
      shapes: [],
      spans: [],
      links: [],
      fullText: "",
      images: [
        image(3, {}),
        image(1, { behindDoc: true, underText: true }),
        image(2, { behindDoc: true }),
      ],
    } as unknown as DocxLayoutPage;
    const doc = { media: new Map(), pageSetup: {}, title: "t" } as unknown as DocxParsedDocument;
    const pdf = decodeRawLatin1(await exportDocxLayoutToPdf([page], doc));
    // A missing picture draws a placeholder rectangle at its x.
    const at = [
      "0.945 0.961 0.976 rg 1.00",
      "(HEADER)",
      "0.945 0.961 0.976 rg 2.00",
      "(BODY)",
      "0.945 0.961 0.976 rg 3.00",
    ].map((mark) => pdf.indexOf(mark));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });
});
