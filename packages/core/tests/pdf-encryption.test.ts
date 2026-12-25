import { describe, expect, it } from "vitest";
import {
  bytesToHex,
  computeFileEncryptionKey,
  computeOwnerEntry,
  computePdfPermissionFlags,
  computeUserEntry,
  deriveObjectKey,
  encryptPdfBytes,
  md5Bytes,
  rc4Transform,
} from "../src/index.js";

function buildMinimalPdf(): Uint8Array {
  const body = [
    "%PDF-1.4",
    "1 0 obj",
    "<< /Type /Catalog /Pages 2 0 R >>",
    "endobj",
    "2 0 obj",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "endobj",
    "3 0 obj",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>",
    "endobj",
    "4 0 obj",
    "<< /Length 12 >>",
    "stream",
    "BT (Hi) Tj ET",
    "endstream",
    "endobj",
    "5 0 obj",
    "<< /Title (Secret Report) >>",
    "endobj",
    "trailer",
    "<< /Size 6 /Root 1 0 R /Info 5 0 R >>",
    "%%EOF",
  ].join("\n");
  return new TextEncoder().encode(body);
}

describe("pdf-crypto & pdf-encryption", () => {
  it("computes RFC 1321 MD5 test vectors accurately", () => {
    const enc = new TextEncoder();
    expect(bytesToHex(md5Bytes(enc.encode("")))).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(bytesToHex(md5Bytes(enc.encode("abc")))).toBe("900150983cd24fb0d6963f7d28e17f72");
    expect(bytesToHex(md5Bytes(enc.encode("message digest")))).toBe(
      "f96b697d7cb7938d525a2f31aaf161d0",
    );
  });

  it("round-trips RC4 encryption and decryption", () => {
    const key = new TextEncoder().encode("Key");
    const plaintext = new TextEncoder().encode("Plaintext");
    const cipher = rc4Transform(key, plaintext);
    expect(bytesToHex(cipher)).toBe("bbf316e8d940af0ad3");
    expect(rc4Transform(key, cipher)).toEqual(plaintext);
  });

  it("computes PDF /P permission bitmask flags", () => {
    const restricted = computePdfPermissionFlags({
      print: false,
      copy: false,
      modify: false,
      annotate: false,
    });
    expect(restricted).toBe(-3904);

    const printAndCopy = computePdfPermissionFlags({
      print: true,
      copy: true,
      modify: false,
      annotate: false,
    });
    expect(printAndCopy & 0x0004).toBe(0x0004);
    expect(printAndCopy & 0x0010).toBe(0x0010);
    expect(printAndCopy & 0x0008).toBe(0);
  });

  it("derives 32-byte /O, 16-byte file key, and 32-byte /U entries", () => {
    const docId = new Uint8Array(16).fill(0xab);
    const p = computePdfPermissionFlags({ print: true, copy: false });
    const o = computeOwnerEntry("user123", "owner456");
    const key = computeFileEncryptionKey("user123", o, p, docId);
    const u = computeUserEntry(key, docId);
    expect(o.length).toBe(32);
    expect(key.length).toBe(16);
    expect(u.length).toBe(32);
  });

  it("encrypts PDF streams, strings, and appends /Encrypt + /ID + xref", () => {
    const plain = buildMinimalPdf();
    const docId = new Uint8Array(16).fill(0x11);
    const result = encryptPdfBytes(plain, {
      userPassword: "open-password",
      ownerPassword: "admin-password",
      permissions: { print: true, copy: false, modify: false, annotate: false },
      documentId: docId,
      algorithm: "rc4-128",
    });

    const text = new TextDecoder("latin1").decode(result.bytes);
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain("/Filter /Standard /V 2 /R 3 /Length 128");
    expect(text).toContain(`/Encrypt ${result.encryptObjectNumber} 0 R`);
    expect(text).toContain(`/ID [<${result.documentIdHex}> <${result.documentIdHex}>]`);
    expect(text).toContain(`/P ${result.permissionFlags}`);
    expect(text).not.toContain("(Secret Report)");
    expect(text).not.toContain("BT (Hi) Tj ET");
    expect(text).toContain("startxref");
    expect(text).toContain("%%EOF");
  });

  it("rejects non-PDF input with UNSUPPORTED_FORMAT", () => {
    expect(() =>
      encryptPdfBytes(new TextEncoder().encode("not a pdf"), { userPassword: "pw" }),
    ).toThrow(/valid %PDF-/);
  });

  it("preserves << >> dictionary delimiters and nested dictionaries (#241)", () => {
    const nestedPdf = new TextEncoder().encode(
      [
        "%PDF-1.4",
        "1 0 obj",
        "<< /Type /Catalog /Pages 2 0 R /MarkInfo << /Marked true >> >>",
        "endobj",
        "2 0 obj",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "endobj",
        "3 0 obj",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> >>",
        "endobj",
        "4 0 obj",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        "endobj",
        "trailer",
        "<< /Size 5 /Root 1 0 R >>",
        "%%EOF",
      ].join("\n"),
    );
    const result = encryptPdfBytes(nestedPdf, { userPassword: "pw" });
    const text = new TextDecoder("latin1").decode(result.bytes);
    expect(text).toContain("<< /Type /Catalog /Pages 2 0 R /MarkInfo << /Marked true >> >>");
    expect(text).toContain("/Resources << /Font << /F1 4 0 R >> >>");
  });

  it("generates cryptographically random /ID independent of userPassword (#243)", () => {
    const plain = buildMinimalPdf();
    const first = encryptPdfBytes(plain, { userPassword: "1234" });
    const second = encryptPdfBytes(plain, { userPassword: "1234" });
    expect(first.documentIdHex).not.toBe(second.documentIdHex);
    const guess = bytesToHex(
      md5Bytes(
        new Uint8Array([
          ...plain.subarray(0, Math.min(plain.length, 256)),
          ...new TextEncoder().encode("1234"),
        ]),
      ),
    ).toUpperCase();
    expect(first.documentIdHex).not.toBe(guess);
  });

  it("refuses to double-encrypt an already-encrypted PDF (#242)", () => {
    const once = encryptPdfBytes(buildMinimalPdf(), { userPassword: "old" });
    expect(() => encryptPdfBytes(once.bytes, { userPassword: "new" })).toThrow(
      /already-encrypted/i,
    );
  });

  it("preserves application/octet-stream subtype and embedded endobj in streams (#249)", () => {
    const payload = "hello\nendobj\n99 0 obj\nworld";
    const pdf = new TextEncoder().encode(
      [
        "%PDF-1.4",
        "1 0 obj",
        "<< /Type /Catalog /Pages 2 0 R >>",
        "endobj",
        "2 0 obj",
        "<< /Type /Pages /Kids [] /Count 0 >>",
        "endobj",
        "3 0 obj",
        `<< /Type /EmbeddedFile /Subtype /application#2Foctet-stream /Length ${payload.length} >>`,
        "stream",
        payload,
        "endstream",
        "endobj",
        "trailer",
        "<< /Size 4 /Root 1 0 R >>",
        "%%EOF",
      ].join("\n"),
    );
    const docId = new Uint8Array(16).fill(0x22);
    const result = encryptPdfBytes(pdf, {
      userPassword: "pw",
      documentId: docId,
      algorithm: "rc4-128",
    });
    const text = new TextDecoder("latin1").decode(result.bytes);
    expect(text).toContain("/Subtype /application#2Foctet-stream");

    const owner = computeOwnerEntry("pw");
    const fileKey = computeFileEncryptionKey("pw", owner, result.permissionFlags, docId);
    const objKey = deriveObjectKey(fileKey, 3, 0);
    const marker = "stream\n";
    const sIdx = text.indexOf(marker);
    const eIdx = text.indexOf("\nendstream", sIdx + marker.length);
    const encryptedBytes = result.bytes.subarray(sIdx + marker.length, eIdx);
    const decrypted = new TextDecoder("latin1").decode(rc4Transform(objKey, encryptedBytes));
    expect(decrypted).toBe(payload);
  });
});
