import { describe, expect, it, vi } from "vitest";
import { bytesToHex } from "../src/pdf-crypto.js";
import { sha256Bytes } from "../src/pdf-sha.js";
import { signPdfBytes } from "../src/pdf-signing.js";

function makeMinimalPdf(): Uint8Array {
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n",
  ];
  let out = "%PDF-1.4\n";
  const offs = [0];
  for (const o of objects) {
    offs.push(out.length);
    out += o;
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

describe("Slice 27.2 PAdES/PKCS#7 incremental signing (#346)", () => {
  it("appends valid /ByteRange incremental update and embeds external CMS bytes", async () => {
    const base = makeMinimalPdf();
    const fakeDer = new Uint8Array([0x30, 0x82, 0x01, 0x02, 0xaa, 0xbb, 0xcc, 0xdd]);
    const signer = vi.fn(async (digest: Uint8Array, signedBytes: Uint8Array) => {
      expect(bytesToHex(digest)).toBe(bytesToHex(sha256Bytes(signedBytes)));
      return fakeDer;
    });

    const res = await signPdfBytes(base, {
      fieldName: "ApprovalSig",
      signerName: "Kim",
      reason: "Approved",
      location: "Seoul",
      placeholderBytes: 128,
      externalSigner: signer,
    });

    expect(signer).toHaveBeenCalledTimes(1);
    const [b0, b1, b2, b3] = res.byteRange;
    expect(b0).toBe(0);
    expect(b2 + b3).toBe(res.bytes.length);
    expect(res.bytes[b1]).toBe(0x3c); // '<'
    expect(res.bytes[b2 - 1]).toBe(0x3e); // '>'

    const text = new TextDecoder("latin1").decode(res.bytes);
    expect(text).toContain("/Filter /Adobe.PPKLite");
    expect(text).toContain("/SubFilter /adbe.pkcs7.detached");
    expect(text).toContain("/Reason (Approved)");
    expect(text).toContain("/Contents <30820102AABBCCDD");
    expect(res.signatureBytesLength).toBe(fakeDer.length);
    expect(res.fieldName).toBe("ApprovalSig");
  });

  it("rejects oversized signature bytes and invalid headers", async () => {
    const base = makeMinimalPdf();
    await expect(
      signPdfBytes(base, {
        placeholderBytes: 64,
        externalSigner: () => new Uint8Array(65),
      }),
    ).rejects.toThrow(/exceeds placeholderBytes/);

    await expect(
      signPdfBytes(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), {
        externalSigner: () => new Uint8Array([1]),
      }),
    ).rejects.toThrow(/%PDF-/);
  });
});
