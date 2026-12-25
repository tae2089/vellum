import { describe, expect, it } from "vitest";
import { EmailDocumentAdapter, parseEmailBytes } from "../src/adapters/email-adapter.js";
import { isTiffMagic, parseTiffIfds, TiffDocumentAdapter } from "../src/adapters/tiff-adapter.js";
import { createDefaultAdapters } from "../src/default-adapters.js";

function buildTwoPageTiff(): Uint8Array {
  // Minimal 2-page little-endian baseline TIFF:
  // Page 1: 2x1 uncompressed RGB (6 bytes)
  // Page 2: 2x1 PackBits grayscale (2 bytes literal run: 0x01, 0x20, 0xE0)
  const buf = new ArrayBuffer(256);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  bytes[0] = 0x49;
  bytes[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true); // first IFD at offset 8

  const writeEntry = (off: number, tag: number, type: number, count: number, val: number) => {
    view.setUint16(off, tag, true);
    view.setUint16(off + 2, type, true);
    view.setUint32(off + 4, count, true);
    if (type === 3 && count === 1) view.setUint16(off + 8, val, true);
    else view.setUint32(off + 8, val, true);
  };

  // IFD 1 at offset 8 (8 entries = 2 + 96 + 4 = 102 bytes -> ends at 110)
  view.setUint16(8, 8, true);
  writeEntry(10, 256, 3, 1, 2); // width = 2
  writeEntry(22, 257, 3, 1, 1); // height = 1
  writeEntry(34, 258, 3, 1, 8); // bitsPerSample = 8 (required per TIFF 6.0 for non-bilevel)
  writeEntry(46, 259, 3, 1, 1); // uncompressed
  writeEntry(58, 262, 3, 1, 2); // RGB
  writeEntry(70, 273, 4, 1, 230); // strip offset
  writeEntry(82, 277, 3, 1, 3); // samplesPerPixel
  writeEntry(94, 279, 4, 1, 6); // byte count
  view.setUint32(106, 112, true); // next IFD at 112

  // Page 1 pixels at 230
  bytes.set([255, 0, 0, 0, 255, 0], 230);

  // IFD 2 at offset 112 (8 entries = 2 + 96 + 4 = 102 bytes -> ends at 214)
  view.setUint16(112, 8, true);
  writeEntry(114, 256, 3, 1, 2);
  writeEntry(126, 257, 3, 1, 1);
  writeEntry(138, 258, 3, 1, 8); // bitsPerSample = 8
  writeEntry(150, 259, 3, 1, 32773); // PackBits
  writeEntry(162, 262, 3, 1, 1); // BlackIsZero
  writeEntry(174, 273, 4, 1, 240);
  writeEntry(186, 277, 3, 1, 1);
  writeEntry(198, 279, 4, 1, 3);
  view.setUint32(210, 0, true); // end of IFD chain

  // Page 2 PackBits data at 240: literal 2 bytes [0x20, 0xE0]
  bytes.set([0x01, 0x20, 0xe0], 240);
  return bytes;
}

describe("tiff & email adapters", () => {
  it("registers TiffDocumentAdapter and EmailDocumentAdapter in createDefaultAdapters", () => {
    const ids = createDefaultAdapters().map((a) => a.id);
    expect(ids).toContain("tiff");
    expect(ids).toContain("email");
  });

  it("parses multi-page uncompressed and PackBits TIFF IFDs", () => {
    const tiff = buildTwoPageTiff();
    expect(isTiffMagic(tiff)).toBe(true);
    const pages = parseTiffIfds(tiff);
    expect(pages).toHaveLength(2);
    expect(Array.from(pages[0]?.rgba ?? [])).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);
    expect(Array.from(pages[1]?.rgba ?? [])).toEqual([
      0x20, 0x20, 0x20, 255, 0xe0, 0xe0, 0xe0, 255,
    ]);
    const adapter = new TiffDocumentAdapter();
    expect(adapter.canHandle("", "scan.bin", tiff)).toBe(true);
  });

  it("parses multipart MIME EML with RFC 2047 subject, UTF-8 body, and attachments", () => {
    const koSubjectB64 = btoa(String.fromCharCode(...new TextEncoder().encode("Vellum 안내 메일")));
    const eml = [
      `Subject: =?UTF-8?B?${koSubjectB64}?=`,
      "From: alice@example.com",
      "To: bob@example.com",
      "Date: Fri, 25 Dec 2026 02:00:00 +0900",
      'Content-Type: multipart/mixed; boundary="b1"',
      "",
      "--b1",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "Hello=20Vellum=0ASecond line",
      "--b1",
      "Content-Type: application/pdf",
      'Content-Disposition: attachment; filename="report.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      btoa("%PDF-1.7"),
      "--b1--",
    ].join("\r\n");

    const parsed = parseEmailBytes(new TextEncoder().encode(eml), "notice.eml");
    expect(parsed.format).toBe("eml");
    expect(parsed.subject).toBe("Vellum 안내 메일");
    expect(parsed.from).toBe("alice@example.com");
    expect(parsed.bodyText).toContain("Hello Vellum");
    expect(parsed.attachments).toEqual([
      { filename: "report.pdf", contentType: "application/pdf", size: 8 },
    ]);

    const adapter = new EmailDocumentAdapter();
    expect(adapter.canHandle("message/rfc822", "notice.eml", new Uint8Array())).toBe(true);
  });

  it("handles Outlook .msg CFBF magic with metadata fallback", () => {
    const msg = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
    const parsed = parseEmailBytes(msg, "archive.msg");
    expect(parsed.format).toBe("msg");
    expect(parsed.subject).toBe("archive.msg");
  });
});
