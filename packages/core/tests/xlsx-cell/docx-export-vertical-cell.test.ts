import { describe, expect, it } from "vitest";
import { DocxDocumentAdapter } from "../../src/adapters/docx/docx-adapter.js";
import type { DocxLayoutPage } from "../../src/adapters/docx/docx-layout-types.js";
import { exportDocxLayoutToPdf } from "../../src/adapters/docx/docx-pdf-export.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import type { DocxParsedDocument } from "../../src/adapters/docx/docx-types.js";
import { decodeRawLatin1 } from "../../src/pdf-raw-latin1.js";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

async function exported(direction: string, text: string) {
  const body = `<w:tbl><w:tr><w:tc><w:tcPr><w:textDirection w:val="${direction}"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
  const files = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "word/document.xml": `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`,
  };
  const bytes = buildStoredZip(
    Object.entries(files).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
  );
  const adapter = new DocxDocumentAdapter();
  await adapter.load({ bytes, fileName: "a.docx" }, {});
  return decodeRawLatin1(await adapter.saveDocument({ format: "pdf" }));
}

describe("#2195 vertical table cells in a PDF exported from DOCX", () => {
  it.each([
    ["tbRl", "0 -1 1 0"],
    ["btLr", "0 1 -1 0"],
  ])("writes the Korean text of a %s cell, turned", async (direction, matrix) => {
    const pdf = await exported(direction, "세로 AB");
    expect(pdf).not.toContain("[object Object]");
    const turned = pdf.slice(pdf.indexOf(`q ${matrix}`));
    expect(pdf).toContain(`q ${matrix}`);
    // 세로 as UTF-16 in the Korean font, then the ASCII letters. In a tbRl cell each Korean
    // character stands on its own (#3727).
    for (const piece of direction === "tbRl" ? ["<C138> Tj", "<B85C> Tj"] : ["<C138B85C> Tj"])
      expect(turned).toContain(piece);
    expect(turned).toContain("( AB) Tj");
  });
});

describe("#3490 vertical cell text stays inside its cell", () => {
  it.each(["tbRl", "btLr"])("clips the %s text to the cell box", async (direction) => {
    const pdf = await exported(direction, "abcdefghijklmnopqrstuvwxyz");
    const clip = pdf.search(/q [\d.]+ [\d.]+ [\d.]+ [\d.]+ re W n/);
    expect(clip).toBeGreaterThan(0);
    const turn = pdf.indexOf(direction === "tbRl" ? "q 0 -1 1 0" : "q 0 1 -1 0");
    expect(turn).toBeGreaterThan(clip);
    expect(pdf.indexOf("\nQ\nQ", turn)).toBeGreaterThan(turn);
  });

  it("leaves an ordinary cell unclipped", async () => {
    expect(await exported("lrTb", "abc")).not.toContain("re W n");
  });
});

describe("#3438 the alignment of a vertical cell across its width", () => {
  const style = { fontSize: 12, color: "#000000", fontFamily: "sans-serif" };
  async function turnedAt(textDirection: string, acrossShift?: number) {
    const line = { x: 80, y: 80, width: 40, height: 16, align: "left" };
    const page = {
      pageIndex: 0,
      width: 595,
      height: 842,
      lines: [],
      cells: [
        {
          x: 72,
          y: 72,
          width: 100,
          height: 100,
          textDirection,
          acrossShift,
          lines: [{ ...line, runs: [{ text: "up", x: 0, width: 20, style }] }],
        },
      ],
      images: [],
      shapes: [],
      spans: [],
      links: [],
      fullText: "",
    } as unknown as DocxLayoutPage;
    const doc = { media: new Map(), pageSetup: {}, title: "t", headerText: "", footerText: "" };
    const pdf = decodeRawLatin1(
      await exportDocxLayoutToPdf([page], doc as unknown as DocxParsedDocument),
    );
    return Number(/q 0 -?1 -?1 0 ([\d.]+) /.exec(pdf)?.[1]);
  }

  it("moves the columns the way they stack", async () => {
    expect(await turnedAt("tbRl", 30)).toBe((await turnedAt("tbRl")) - 30);
    expect(await turnedAt("btLr", 30)).toBe((await turnedAt("btLr")) + 30);
  });
});
