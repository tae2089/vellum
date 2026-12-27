import { describe, expect, it } from "vitest";
import { extractPdfAttachments, formatAttachmentSize } from "../src/pdf-attachments.js";

describe("pdf-attachments", () => {
  it("extracts raw embedded files with decoded mimeType and UTF-16BE names", async () => {
    const payload = "hello-vellum-attachment";
    const pdfText = [
      "%PDF-1.7",
      "1 0 obj << /Type /Catalog /Names << /EmbeddedFiles << /Names [(report.txt) 10 0 R] >> >> >> endobj",
      "10 0 obj",
      "<< /Type /Filespec /F (report.txt) /UF <FEFF007200650070006F00720074002E007400780074> /Desc (Sample attachment) /EF << /F 11 0 R >> >>",
      "endobj",
      "11 0 obj",
      `<< /Type /EmbeddedFile /Subtype /text#2Fplain /Length ${payload.length} >>`,
      "stream",
      payload,
      "endstream",
      "endobj",
      "trailer << /Root 1 0 R >>\n%%EOF",
    ].join("\n");

    const attachments = await extractPdfAttachments(new TextEncoder().encode(pdfText));
    expect(attachments).toHaveLength(1);
    expect(attachments[0]?.fileName).toBe("report.txt");
    expect(attachments[0]?.mimeType).toBe("text/plain");
    expect(attachments[0]?.description).toBe("Sample attachment");
    expect(attachments[0]?.size).toBe(payload.length);
    expect(new TextDecoder().decode(attachments[0]?.data)).toBe(payload);
  });

  it("formats attachment byte sizes cleanly", () => {
    expect(formatAttachmentSize(512)).toBe("512 B");
    expect(formatAttachmentSize(2048)).toBe("2.0 KB");
    expect(formatAttachmentSize(2 * 1024 * 1024)).toBe("2.00 MB");
  });

  it("decodes UTF-16BE literal /UF, escaped parentheses, and uncompressed embedded PDFs (#215)", async () => {
    const embeddedPdf = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF";
    // "보고서.pdf" in UTF-16BE: FE FF BCF4 ACE0 C11C 002E 0070 0064 0066
    const ufBytes = new Uint8Array([
      0xfe, 0xff, 0xbc, 0xf4, 0xac, 0xe0, 0xc1, 0x1c, 0x00, 0x2e, 0x00, 0x70, 0x00, 0x64, 0x00,
      0x66,
    ]);

    const part1 = new TextEncoder().encode(
      [
        "%PDF-1.7",
        "1 0 obj << /Type /Catalog /Names << /EmbeddedFiles << /Names [(a) 10 0 R (b) 12 0 R] >> >> >> endobj",
        "10 0 obj",
        "<< /Type /Filespec /F (fallback.pdf) /UF (",
      ].join("\n"),
    );
    const part2 = new TextEncoder().encode(
      [
        ") /EF << /UF 11 0 R >> >>",
        "endobj",
        "11 0 obj",
        `<< /Type /EmbeddedFile /Subtype /application#2Fpdf /Length ${embeddedPdf.length} >>`,
        "stream",
        embeddedPdf,
        "endstream",
        "endobj",
        "12 0 obj",
        "<< /Type /Filespec /F (report \\(final\\).pdf) /EF << /F 13 0 R >> >>",
        "endobj",
        "13 0 obj",
        "<< /Type /EmbeddedFile /Length 3 >>",
        "stream",
        "abc",
        "endstream",
        "endobj",
        "trailer << /Root 1 0 R >>\n%%EOF",
      ].join("\n"),
    );

    const pdf = new Uint8Array(part1.length + ufBytes.length + part2.length);
    pdf.set(part1, 0);
    pdf.set(ufBytes, part1.length);
    pdf.set(part2, part1.length + ufBytes.length);

    const attachments = await extractPdfAttachments(pdf);
    expect(attachments).toHaveLength(2);
    expect(attachments[0]?.fileName).toBe("보고서.pdf");
    expect(new TextDecoder().decode(attachments[0]?.data)).toBe(embeddedPdf);
    expect(attachments[1]?.fileName).toBe("report (final).pdf");
  });
});
