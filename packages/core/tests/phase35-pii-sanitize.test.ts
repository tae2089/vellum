import { describe, expect, it } from "vitest";
import { createPdfFromMarkdown, detectPiiInPages, sanitizePdfDocument } from "../src/index.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

function makeDirtyPdf(): Uint8Array {
  const parts: string[] = [
    "%PDF-1.7\n",
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Metadata 5 0 R /OpenAction << /S /JavaScript /JS (app.alert('x')) >> /Names << /EmbeddedFiles << /Names [(secret.txt) 6 0 R] >> >> /AF [6 0 R] >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Annots [7 0 R] >>\nendobj\n",
    "4 0 obj\n<< /Length 44 >>\nstream\nBT /F1 12 Tf 72 720 Td (Safe text) Tj ET\nendstream\nendobj\n",
    "5 0 obj\n<< /Type /Metadata /Subtype /XML /Length 12 >>\nstream\n<xmp>a</xmp>\nendstream\nendobj\n",
    "6 0 obj\n<< /Type /Filespec /F (secret.txt) /EF << /F 4 0 R >> >>\nendobj\n",
    "7 0 obj\n<< /Type /Annot /Subtype /Text /Rect [10 10 20 20] /Contents (note) >>\nendobj\n",
    "8 0 obj\n<< /Author (Alice) /Title (Secret) >>\nendobj\n",
  ];
  const header = parts[0] ?? "";
  let offset = header.length;
  const offs: number[] = [0];
  for (let i = 1; i < parts.length; i++) {
    offs.push(offset);
    offset += parts[i]?.length ?? 0;
  }
  const xref =
    `xref\n0 ${offs.length}\n0000000000 65535 f \n` +
    offs
      .slice(1)
      .map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)
      .join("") +
    `trailer\n<< /Size ${offs.length} /Root 1 0 R /Info 8 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  return encodeRawLatin1(parts.join("") + xref);
}

describe("phase 35.4 PII auto-detection & document sanitization", () => {
  it("detects Korean RRN, Luhn-valid cards, email, phone, SSN, and custom patterns", () => {
    const text =
      "주민번호: 900101-1234567, 카드: 4111 1111 1111 1111, 잘못된카드: 4111 1111 1111 1112, " +
      "이메일: alice@example.com, 연락처: 010-1234-5678, SSN: 123-45-6789, 사번: EMP-98765";
    const matches = detectPiiInPages([{ pageIndex: 0, text }], {
      customPatterns: [{ label: "employee-id", pattern: /\bEMP-\d{5}\b/ }],
    });
    const byCat = new Map(matches.map((m) => [m.category, m]));
    expect(byCat.get("kr-rrn")?.maskedPreview).toBe("900101-1******");
    expect(byCat.get("credit-card")?.value).toBe("4111 1111 1111 1111");
    expect(byCat.get("credit-card")?.maskedPreview).toBe("****-****-****-1111");
    expect(matches.some((m) => m.value === "4111 1111 1111 1112")).toBe(false);
    expect(byCat.get("email")?.maskedPreview).toBe("a***@example.com");
    expect(byCat.get("phone")?.maskedPreview).toBe("*******5678");
    expect(byCat.get("ssn")?.maskedPreview).toBe("***-**-6789");
    expect(byCat.get("custom")?.label).toBe("employee-id");
    expect(matches.length).toBe(6);
  });

  it("strips metadata, JavaScript, open actions, attachments, and annotations", () => {
    const dirty = makeDirtyPdf();
    const res = sanitizePdfDocument(dirty);
    expect(res.removedCount).toBeGreaterThanOrEqual(5);
    expect(res.removedCategories).toEqual(
      expect.arrayContaining(["metadata", "javascript", "actions", "attachments", "annotations"]),
    );
    const out = decodeRawLatin1(res.bytes);
    expect(out).not.toContain("/Metadata");
    expect(out).not.toContain("/JavaScript");
    expect(out).not.toContain("/OpenAction");
    expect(out).not.toContain("/EmbeddedFiles");
    expect(out).not.toContain("/AF");
    expect(out).not.toContain("/Annots");
    expect(out).not.toContain("/Info");
    expect(out).toContain("Safe text");
  });

  it("supports selective category sanitization without breaking clean PDFs", () => {
    const clean = createPdfFromMarkdown("# Clean Doc\n\nBody text");
    const res = sanitizePdfDocument(clean, { categories: ["metadata"] });
    expect(decodeRawLatin1(res.bytes)).toContain("%PDF-1.7");
    expect(decodeRawLatin1(res.bytes)).toContain("%%EOF");
  });
});
