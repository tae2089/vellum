import { describe, expect, it } from "vitest";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import {
  findTokenSpansWithBoundary,
  scrubXmpXmlText,
} from "../src/worker/pdf-redact-text-scrub.js";
import { hasType3FontInPdf, pageUsesType3Font } from "../src/worker/pdfium-redaction-type3.js";

describe("Slice 4 (#4050): Type3 detection, Unicode boundaries, and XMP XML tokenizer", () => {
  it("ignores /Subtype /Type3 literals and comments inside non-Type3 PDFs", () => {
    const pdf = encodeRawLatin1(
      "%PDF-1.4\n" +
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n" +
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n" +
        "3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> >> endobj\n" +
        "4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Note (/Subtype /Type3) >> endobj\n" +
        "% /Subtype /Type3\n" +
        "trailer << /Root 1 0 R >>\n%%EOF\n",
    );
    expect(hasType3FontInPdf(pdf)).toBe(false);
    expect(pageUsesType3Font(pdf, 0)).toBe(false);
  });

  it("enforces Unicode word boundaries for non-Hangul scripts while keeping Korean rules", () => {
    expect(findTokenSpansWithBoundary("cafés and café.", "café")).toEqual([[10, 14]]);
    expect(findTokenSpansWithBoundary("홍길동에게 연락", "홍길동")).toEqual([[0, 3]]);
    expect(findTokenSpansWithBoundary("김철의 서류", "김철")).toEqual([[0, 2]]);
    expect(findTokenSpansWithBoundary("김철수 서류", "김철")).toEqual([]);
    expect(findTokenSpansWithBoundary("Москвабад и Москва.", "Москва")).toEqual([[12, 18]]);
  });

  it("preserves comments, CDATA, PIs, and '>' inside quoted attributes in scrubXmpXmlText", () => {
    const xml =
      '<?xpacket begin="secret"?>' +
      "<!-- secret comment -->" +
      "<dc:title><![CDATA[secret cdata]]></dc:title>" +
      '<dc:creator attr="a > secret b">Hello secret world</dc:creator>';
    const res = scrubXmpXmlText(xml, ["secret"]);
    expect(res.matchedTokens).toEqual(["secret"]);
    expect(res.xml).toContain('<?xpacket begin="secret"?>');
    expect(res.xml).toContain("<!-- secret comment -->");
    expect(res.xml).toContain("<![CDATA[secret cdata]]>");
    expect(res.xml).toContain('attr="a &gt; b"');
    expect(res.xml).toContain(">Hello world<");
  });
});
