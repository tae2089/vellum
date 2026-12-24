import { describe, expect, it } from "vitest";
import { extractPdfAttachments, formatAttachmentSize } from "../src/pdf-attachments.js";

describe("pdf-attachments", () => {
  it("extracts raw embedded files with decoded mimeType and UTF-16BE names", async () => {
    const payload = "hello-vellum-attachment";
    const pdfText = [
      "%PDF-1.7",
      "10 0 obj",
      "<< /Type /Filespec /F (report.txt) /UF <FEFF007200650070006F00720074002E007400780074> /Desc (Sample attachment) /EF << /F 11 0 R >> >>",
      "endobj",
      "11 0 obj",
      `<< /Type /EmbeddedFile /Subtype /text#2Fplain /Length ${payload.length} >>`,
      "stream",
      payload,
      "endstream",
      "endobj",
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
});
