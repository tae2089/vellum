import { describe, expect, it } from "vitest";
import {
  bytesToHex,
  computeFileEncryptionKey,
  computeOwnerEntry,
  computePdfPermissionFlags,
  computeUserEntry,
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
});
