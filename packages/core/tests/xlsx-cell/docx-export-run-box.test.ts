import { describe, expect, it } from "vitest";
import { DocxDocumentAdapter } from "../../src/adapters/docx/docx-adapter.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { decodeRawLatin1 } from "../../src/pdf-raw-latin1.js";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

async function exported(body: string) {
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

const para = (rPr: string, text = "word") =>
  `<w:p><w:r><w:rPr>${rPr}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;

describe("#3469 run borders and shading patterns in a PDF exported from DOCX", () => {
  it("strokes the four sides of a character border", async () => {
    const pdf = await exported(para('<w:bdr w:val="single" w:sz="8" w:color="00AA00"/>'));
    expect(pdf.match(/0\.000 0\.667 0\.000 RG 1\.00 w [\d. ]+m [\d. ]+l S/g)).toHaveLength(4);
  });

  it("tiles a shading pattern over the fill, clipped to the run", async () => {
    const pdf = await exported(
      para('<w:shd w:val="pct50" w:color="00A000" w:fill="FFFF00"/>', "shaded words here") +
        para('<w:shd w:val="pct50" w:color="00A000" w:fill="FFFF00"/>', "more"),
    );
    expect(pdf).toMatch(/1\.000 1\.000 0\.000 rg [\d.]+ [\d.]+ [\d.]+ [\d.]+ re f/);
    expect(pdf).toMatch(/re W n\nq 1 0 0 1 \d+ \d+ cm \/Sh0 Do Q/);
    // One tile form, listed in the page's resources once.
    expect(pdf.match(/\/Subtype \/Form/g)).toHaveLength(1);
    expect(pdf.match(/\/Sh0 \d+ 0 R/g)).toHaveLength(1);
    expect(pdf).toContain("0.000 0.627 0.000 rg 0 7 1 1 re");
  });

  it("paints a highlight and nothing else for ordinary text", async () => {
    const marked = await exported(para('<w:highlight w:val="yellow"/>'));
    expect(marked).toMatch(/1\.000 1\.000 0\.000 rg [\d.]+ [\d.]+ [\d.]+ [\d.]+ re f/);
    const plain = await exported(para(""));
    expect(plain).not.toContain(" re f");
    expect(plain).not.toContain(" re W n");
  });
});
