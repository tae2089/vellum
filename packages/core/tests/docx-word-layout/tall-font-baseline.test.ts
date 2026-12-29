import { describe, expect, it } from "vitest";
import { DocxDocumentAdapter } from "../../src/adapters/docx/docx-adapter.js";
import { lineBaseline } from "../../src/adapters/docx/docx-page/list-marker.js";
import { lineTextAscent } from "../../src/adapters/docx/docx-para/line-vertical.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { centerCellLines } from "../../src/adapters/docx/docx-table/cell-lines.js";
import { decodeRawLatin1 } from "../../src/pdf-raw-latin1.js";
import { lay, linesOf } from "./fixture.js";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function malgunRun(text: string, font = "맑은 고딕", sz = 20) {
  return `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}"/><w:sz w:val="${sz}"/></w:rPr><w:t>${text}</w:t></w:r>`;
}

describe("#3903 tall-metric font baseline matches Word", () => {
  it("places Malgun Gothic 10pt baseline at ~1.44x while preserving line height", async () => {
    const { pages } = await lay(`<w:p>${malgunRun("한글")}</w:p>`);
    const line = linesOf(pages[0])[0];
    expect(line).toBeDefined();
    if (!line) return;
    expect(line.height).toBeCloseTo(17.29, 1);
    expect(lineTextAscent(line)).toBeCloseTo(14.39, 1);
    expect(lineBaseline(line) - line.y).toBeCloseTo(14.39, 1);
  });

  it("keeps default/unnamed sans-serif 10pt baseline at 0.85x", async () => {
    const { pages } = await lay(`<w:p><w:r><w:t>plain</w:t></w:r></w:p>`);
    const line = linesOf(pages[0])[0];
    expect(line).toBeDefined();
    if (!line) return;
    expect(lineTextAscent(line)).toBeCloseTo(8.5, 2);
    expect(lineBaseline(line) - line.y).toBeCloseTo(8.5, 2);
  });

  it("does not double-shift a Malgun Gothic table cell line past its row height", async () => {
    const { pages } = await lay(`<w:p>${malgunRun("셀")}</w:p>`);
    const line = linesOf(pages[0])[0];
    expect(line).toBeDefined();
    if (!line) return;
    const [centered] = centerCellLines([{ ...line, y: 0 }], false);
    expect(centered).toBeDefined();
    if (!centered) return;
    expect(centered.y).toBeGreaterThanOrEqual(0);
    expect(centered.y).toBeLessThan(2);
    expect(lineBaseline(centered)).toBeLessThan(line.height);
  });

  it("positions Malgun Gothic PDF export baseline at pageH - line.y - ~14.4", async () => {
    const files = {
      "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
      "word/document.xml": `<w:document xmlns:w="${W}"><w:body><w:p>${malgunRun("Hello", "Malgun Gothic", 20)}</w:p></w:body></w:document>`,
    };
    const bytes = buildStoredZip(
      Object.entries(files).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
    );
    const adapter = new DocxDocumentAdapter();
    await adapter.load({ bytes, fileName: "malgun.docx" }, {});
    const pdf = decodeRawLatin1(await adapter.saveDocument({ format: "pdf" }));
    const m = /BT \/F1 10\.0 Tf [^\n]*1 0 0 1 [\d.]+ ([\d.]+) Tm \(Hello\) Tj/.exec(pdf);
    expect(m).not.toBeNull();
    const yPdf = Number(m?.[1]);
    // Default page height 842pt, marginTop 54pt -> 842 - 54 - 14.39 = 773.61
    expect(yPdf).toBeCloseTo(842 - 54 - 14.39, 0);
  });
});
