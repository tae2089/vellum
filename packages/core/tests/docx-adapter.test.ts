import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import { VellumEngine } from "../src/engine.js";
import { WebFontLoader } from "../src/fonts/font-loader.js";

const encoder = new TextEncoder();

function buildStoredZip(files: Array<{ name: string; content: string }>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const dataBytes = encoder.encode(file.content);

    const local = new Uint8Array(30 + nameBytes.length + dataBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(dataBytes, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);
    offset += local.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + eocd.length);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

describe("DocxDocumentAdapter", () => {
  it("supports outline, links, comments as annotations, pagination, and regex/wholeWord search via VellumEngine", async () => {
    const docx = buildStoredZip([
      {
        name: "word/_rels/document.xml.rels",
        content:
          '<Relationships><Relationship Id="r1" Target="https://example.com"/><Relationship Id="rBad" Target="javascript:alert(1)"/></Relationships>',
      },
      {
        name: "word/styles.xml",
        content:
          '<w:styles><w:style w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style></w:styles>',
      },
      {
        name: "word/comments.xml",
        content:
          '<w:comments><w:comment w:id="c1" w:author="Reviewer"><w:p><w:r><w:t>워드 코멘트</w:t></w:r></w:p></w:comment></w:comments>',
      },
      {
        name: "word/document.xml",
        content: `
          <w:document><w:body>
            <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>개요 섹션</w:t></w:r></w:p>
            <w:p><w:hyperlink r:id="r1"><w:r><w:t>Example Link</w:t></w:r></w:hyperlink><w:hyperlink r:id="rBad"><w:r><w:t>Blocked</w:t></w:r></w:hyperlink></w:p>
            <w:p><w:r><w:br w:type="page"/></w:r></w:p>
            <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>세부 섹션 2026-12-24</w:t></w:r></w:p>
          </w:body></w:document>`,
      },
    ]);

    const engine = new VellumEngine();
    const file = new File([docx], "rich.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    const info = await engine.load(file);

    expect(info.pageCount).toBe(2);
    expect(info.outline.map((o) => [o.title, o.pageIndex])).toEqual([
      ["개요 섹션", 0],
      ["세부 섹션 2026-12-24", 1],
    ]);

    const links = await engine.getPageLinks(0);
    expect(links).toHaveLength(1);
    expect(links[0]?.uri).toBe("https://example.com");

    const annots = await engine.listAnnotations();
    expect(annots).toHaveLength(1);
    expect(annots[0]?.kind.type).toBe("note");

    const dateHits = await engine.search("\\d{4}-\\d{2}-\\d{2}", { regex: true });
    expect(dateHits.matches).toHaveLength(1);
    expect(dateHits.matches[0]?.pageIndex).toBe(1);

    engine.dispose();
  });

  it("loads only matched custom fonts when customFontUrl is configured and skips fetch when omitted", async () => {
    const docx = buildStoredZip([
      {
        name: "word/document.xml",
        content:
          '<w:document><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Malgun Gothic"/></w:rPr><w:t>한글 폰트</w:t></w:r></w:p></w:body></w:document>',
      },
    ]);
    const requestedUrls: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith("/fonts.json")) {
        return new Response(
          JSON.stringify({
            fontList: [
              { id: "NotoSansKR", family: "Noto Sans KR", file: "noto.woff2" },
              { id: "Unused", family: "Unused", file: "unused.woff2" },
            ],
            matchPatterns: [{ match: "Malgun*Gothic*", target: "NotoSansKR", type: "wildcard" }],
          }),
          { status: 200 },
        );
      }
      return new Response(new Uint8Array([0, 1, 2, 3]), { status: 200 });
    });

    const loader = new WebFontLoader({ fetchImpl: mockFetch as unknown as typeof fetch });
    const adapter = new DocxDocumentAdapter(loader);
    const source = {
      bytes: docx,
      fileName: "fonts.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    };

    await adapter.load(source, {});
    expect(requestedUrls).toEqual([]);

    await adapter.load(source, { customFontUrl: "/custom-fonts" });
    expect(requestedUrls).toEqual(["/custom-fonts/fonts.json", "/custom-fonts/noto.woff2"]);
    adapter.dispose();
  });

  it("exports loaded DOCX to a valid PDF 1.4 binary preserving pages and URI links", async () => {
    const docx = buildStoredZip([
      {
        name: "word/_rels/document.xml.rels",
        content:
          '<Relationships><Relationship Id="r1" Target="https://github.com/tae2089/vellum"/></Relationships>',
      },
      {
        name: "word/document.xml",
        content: `
          <w:document><w:body>
            <w:p><w:r><w:t>Page 1 Export</w:t></w:r><w:hyperlink r:id="r1"><w:r><w:t>Vellum</w:t></w:r></w:hyperlink></w:p>
            <w:p><w:r><w:br w:type="page"/></w:r></w:p>
            <w:p><w:r><w:t>Page 2 Export</w:t></w:r></w:p>
          </w:body></w:document>`,
      },
    ]);

    const engine = new VellumEngine();
    await engine.load(
      new File([docx], "export.docx", {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
    );
    const pdfBytes = await engine.saveDocument();
    const pdfText = new TextDecoder().decode(pdfBytes);

    expect(pdfText.startsWith("%PDF-1.4\n")).toBe(true);
    expect(pdfText.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(pdfText).toContain("/Count 2");
    expect(pdfText).toContain("/URI (https://github.com/tae2089/vellum)");
    expect(pdfText).toContain("Page 1 Export");
    expect(pdfText).toContain("Page 2 Export");

    engine.dispose();
  });

  it("supports Korean wholeWord search and multiple matches per page (#183, #184)", async () => {
    const fixtureBytes = readFileSync(
      resolve(import.meta.dirname, "../../../tests/fixtures/rich-korean-sample.docx"),
    );
    const engine = new VellumEngine();
    await engine.load(
      new File([fixtureBytes], "rich-korean-sample.docx", {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
    );

    const wholeHit = await engine.search("기술", { wholeWord: true });
    expect(wholeHit.matches.length).toBeGreaterThanOrEqual(1);
    engine.dispose();

    // Negative control: 서울 should not match 서울시 with wholeWord: true; multi-match & multi-span
    const docx = buildStoredZip([
      {
        name: "word/document.xml",
        content: `<w:document><w:body>
          <w:p><w:r><w:t>서울시</w:t></w:r></w:p>
          <w:p><w:r><w:t>서울 특별시 서울</w:t></w:r></w:p>
          <w:p><w:r><w:t>hello </w:t></w:r><w:r><w:t>world</w:t></w:r></w:p>
        </w:body></w:document>`,
      },
    ]);
    const engine2 = new VellumEngine();
    await engine2.load(
      new File([docx], "search.docx", {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
    );
    const seoulHits = await engine2.search("서울", { wholeWord: true });
    expect(seoulHits.matches).toHaveLength(2);
    const multiSpan = await engine2.search("hello world");
    expect(multiSpan.matches).toHaveLength(1);
    expect(multiSpan.matches[0]?.rects).toHaveLength(2);
    engine2.dispose();
  });

  it("exports Korean text and embedded images to PDF and rejects unsupported characters (#204)", async () => {
    const fixtureBytes = readFileSync(
      resolve(import.meta.dirname, "../../../tests/fixtures/rich-korean-sample.docx"),
    );
    const engine = new VellumEngine();
    await engine.load(
      new File([fixtureBytes], "rich-korean-sample.docx", {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
    );
    const pdfBytes = await engine.saveDocument();
    const pdfLatin1 = new TextDecoder("latin1").decode(pdfBytes);

    expect(pdfLatin1).toContain("/HYGoThic-Medium");
    expect(pdfLatin1).toContain("/UniKS-UTF16-H");
    expect(pdfLatin1).toContain("/Subtype /Image");
    expect(pdfLatin1).toContain("/Im1 Do");
    expect(pdfLatin1).not.toContain("(??");
    engine.dispose();

    const unsupportedDocx = buildStoredZip([
      {
        name: "word/document.xml",
        content: `<w:document><w:body><w:p><w:r><w:t>Emoji 😀</w:t></w:r></w:p></w:body></w:document>`,
      },
    ]);
    const engine2 = new VellumEngine();
    await engine2.load(
      new File([unsupportedDocx], "emoji.docx", {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
    );
    const substitutedPdf = await engine2.saveDocument();
    expect(new TextDecoder("latin1").decode(substitutedPdf)).toContain("(Emoji ?) Tj");
    engine2.dispose();
  });
});
