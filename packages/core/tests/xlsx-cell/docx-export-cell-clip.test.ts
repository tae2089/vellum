import { describe, expect, it } from "vitest";
import type { DocxLayoutPage } from "../../src/adapters/docx/docx-layout-types.js";
import { exportDocxLayoutToPdf } from "../../src/adapters/docx/docx-pdf-export.js";
import type { DocxParsedDocument } from "../../src/adapters/docx/docx-types.js";
import { decodeRawLatin1 } from "../../src/pdf-raw-latin1.js";

const style = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  fontSize: 14,
  color: "#000000",
  highlight: null,
  fontFamily: "sans-serif",
};

async function exported(clipContent: boolean) {
  const line = {
    x: 74,
    y: 72,
    width: 90,
    height: 18,
    align: "left",
    runs: [{ text: "TALL", x: 0, width: 30, style }],
  };
  const page = {
    pageIndex: 0,
    width: 595,
    height: 842,
    lines: [],
    cells: [{ x: 72, y: 72, width: 100, height: 8, lines: [line], clipContent }],
    images: [],
    shapes: [],
    spans: [],
    links: [],
    fullText: "",
  } as unknown as DocxLayoutPage;
  const doc = {
    media: new Map(),
    pageSetup: {},
    title: "t",
    headerText: "",
    footerText: "",
  } as unknown as DocxParsedDocument;
  return decodeRawLatin1(await exportDocxLayoutToPdf([page], doc));
}

describe("#2846 an exactly tall row in a PDF exported from DOCX", () => {
  it("clips the text to the cell box, and only there", async () => {
    const pdf = await exported(true);
    const clip = pdf.indexOf("q 72.00 762.00 100.00 8.00 re W n");
    expect(clip).toBeGreaterThan(0);
    expect(pdf.indexOf("(TALL)")).toBeGreaterThan(clip);
    expect(pdf.indexOf("\nQ", pdf.indexOf("(TALL)"))).toBeGreaterThan(0);
    expect(await exported(false)).not.toContain("re W n");
  });
});
