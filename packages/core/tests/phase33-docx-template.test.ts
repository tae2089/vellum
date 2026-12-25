import { describe, expect, it } from "vitest";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import {
  renderDocxTemplate,
  renderDocxTemplateXml,
  stitchSplitRuns,
} from "../src/adapters/docx/docx-template.js";

const enc = (s: string) => new TextEncoder().encode(s);

function buildTemplateDocx(documentXml: string): Uint8Array {
  return buildStoredZip([
    {
      name: "[Content_Types].xml",
      data: enc(
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ),
    },
    {
      name: "_rels/.rels",
      data: enc(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ),
    },
    { name: "word/document.xml", data: enc(documentXml) },
  ]);
}

describe("Phase 33.2 — DOCX template document generation engine", () => {
  it("stitches split Word runs, evaluates #if/#else, escapes XML, and expands table rows", () => {
    const rawXml = `
      <w:document><w:body>
        <w:p><w:r><w:t>{{comp</w:t></w:r><w:r><w:t>any.name}}</w:t></w:r></w:p>
        <w:p><w:r><w:t>{{#if approved}}승인됨{{else}}보류{{/if}}</w:t></w:r></w:p>
        <w:tbl>
          <w:tr>
            <w:tc><w:p><w:r><w:t>{{#each items}}{{@number}}</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>{{name}}</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>{{amount}}{{/each}}</w:t></w:r></w:p></w:tc>
          </w:tr>
        </w:tbl>
      </w:body></w:document>
    `;

    expect(stitchSplitRuns(rawXml)).toContain("{{company.name}}");

    const rendered = renderDocxTemplateXml(rawXml, {
      company: { name: 'Vellum <R&D> "Labs"' },
      approved: true,
      items: [
        { name: "라이선스", amount: "1,000,000원" },
        { name: "기술 지원", amount: "500,000원" },
      ],
    });

    expect(rendered).toContain("Vellum &lt;R&amp;D&gt; &quot;Labs&quot;");
    expect(rendered).toContain("승인됨");
    expect(rendered).not.toContain("보류");
    expect(rendered.match(/<w:tr>/g)?.length).toBe(2);
    expect(rendered).toContain("라이선스");
    expect(rendered).toContain("기술 지원");
    expect(rendered).not.toContain("{{#each");
  });

  it("generates a valid Korean contract DOCX loadable and searchable in DocxDocumentAdapter", async () => {
    const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:r><w:t>계약서: {{contractTitle}}</w:t></w:r></w:p>
          <w:p><w:r><w:t>갑: {{client.name}}</w:t></w:r></w:p>
          <w:p><w:r><w:t>{{#each clauses}}{{@number}}. {{this}}{{/each}}</w:t></w:r></w:p>
          <w:sectPr/>
        </w:body>
      </w:document>`;

    const template = buildTemplateDocx(docXml);
    const outBytes = await renderDocxTemplate(template, {
      contractTitle: "Vellum SDK 공급 계약",
      client: { name: "주식회사 벨럼코리아" },
      clauses: ["소프트웨어 라이선스 제공", "연간 유지보수 지원"],
    });

    const adapter = new DocxDocumentAdapter();
    const info = await adapter.load(
      {
        bytes: outBytes,
        fileName: "generated-contract.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      {},
    );
    expect(info.pageCount).toBe(1);
    const found = await adapter.search("주식회사 벨럼코리아");
    expect(found.matches.length).toBeGreaterThanOrEqual(1);
    const clauseFound = await adapter.search("연간 유지보수 지원");
    expect(clauseFound.matches.length).toBeGreaterThanOrEqual(1);
  });
});
