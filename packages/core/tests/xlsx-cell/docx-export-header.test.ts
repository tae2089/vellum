import { describe, expect, it } from "vitest";
import { DocxDocumentAdapter } from "../../src/adapters/docx/docx-adapter.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { decodeRawLatin1 } from "../../src/pdf-raw-latin1.js";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const run = (text: string, rpr = "") => `<w:r><w:rPr>${rpr}</w:rPr><w:t>${text}</w:t></w:r>`;

async function exported(header: string) {
  const files: Record<string, string> = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "word/document.xml": `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p>${run("Body text")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="h"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="h" Type="${R}/header" Target="header1.xml"/></Relationships>`,
    "word/header1.xml": `<w:hdr xmlns:w="${W}">${header}</w:hdr>`,
  };
  const bytes = buildStoredZip(
    Object.entries(files).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
  );
  const adapter = new DocxDocumentAdapter();
  await adapter.load({ bytes, fileName: "a.docx" }, {});
  return decodeRawLatin1(await adapter.saveDocument({ format: "pdf" }));
}

describe("#2511 headers in a PDF exported from DOCX", () => {
  it("draws the laid out lines with their style and paragraph border", async () => {
    const pdf = await exported(
      `<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="12" w:color="0000FF"/></w:pBdr></w:pPr>${run("Header bold red", '<w:b/><w:color w:val="FF0000"/><w:sz w:val="36"/>')}</w:p>`,
    );
    expect(pdf).toContain("/F1B 18.0 Tf 1.000 0.000 0.000 rg");
    expect(pdf).toContain("(Header bold red)");
    // The blue rule under the header.
    expect(pdf).toContain("0.000 0.000 1.000 RG 1.50 w");
    expect(pdf.indexOf("0.000 0.000 1.000 RG")).toBeLessThan(pdf.indexOf("(Header bold red)"));
    expect(pdf).not.toContain("0.420 0.447 0.502 rg");
  });
});
