import { describe, expect, it, vi } from "vitest";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { convertToPdfA2b } from "../src/pdfa-converter.js";
import { resolveSignedPdfSaveBytes } from "../src/worker/pdf-worker-save.js";
import type { VellumCoreModule } from "../src/worker/pdfium-types.js";
import { verifyPdfSignaturesViaRust } from "../src/worker/security-bridge.js";

function buildPdf(objs: string[], trailerExtra = ""): Uint8Array {
  let out = "%PDF-1.7\n";
  const offs = [0];
  for (const o of objs) {
    offs.push(out.length);
    out += o;
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R ${trailerExtra}>>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(out);
}

function readStreamForObj(pdfBytes: Uint8Array, objNum: number): string {
  const text = decodeRawLatin1(pdfBytes);
  const re = new RegExp(`${objNum} 0 obj\\n[\\s\\S]*?stream\\n([\\s\\S]*?)\\nendstream`);
  return re.exec(text)?.[1] ?? "";
}

describe("Batch 12: PDF/A metadata, trusted CA bridge, resigned save & encryption", () => {
  it("#550 invokes _vellum_rs_verify_pdf_signatures_with_options with fingerprints and UTC timestamp", () => {
    const heap = new Uint8Array(4096);
    let cursor = 64;
    const decoded: string[] = [];
    const encoder = new TextEncoder();
    const responseJson = JSON.stringify({
      hasSignatures: true,
      allValidStructure: true,
      allCryptographicallyVerified: true,
      signatures: [],
    });
    const outBytes = encoder.encode(`${responseJson}\0`);

    // biome-ignore-start lint/style/useNamingConvention: Mock Rust WASM C ABI symbols
    const core = {
      HEAPU8: heap,
      _malloc: (n: number) => {
        const ptr = cursor;
        cursor += Math.max(8, Math.ceil(n / 8) * 8);
        return ptr;
      },
      _free: () => {},
      _vellum_rs_free_string: () => {},
      _vellum_rs_verify_pdf_signatures: vi.fn(() => 0),
      _vellum_rs_verify_pdf_signatures_with_options: vi.fn(
        (_b: number, _l: number, fpsPtr: number, nowPtr: number) => {
          const readC = (p: number) => {
            let end = p;
            while (heap[end] !== 0) end += 1;
            return new TextDecoder().decode(heap.subarray(p, end));
          };
          decoded.push(readC(fpsPtr), readC(nowPtr));
          const resPtr = cursor;
          heap.set(outBytes, resPtr);
          cursor += outBytes.length;
          return resPtr;
        },
      ),
      UTF8ToString: (p: number) => {
        let end = p;
        while (heap[end] !== 0) end += 1;
        return new TextDecoder().decode(heap.subarray(p, end));
      },
    } as unknown as VellumCoreModule;
    // biome-ignore-end lint/style/useNamingConvention: Mock Rust WASM C ABI symbols

    const fp = "a".repeat(64);
    const report = verifyPdfSignaturesViaRust(core, new Uint8Array([1, 2, 3]), {
      trustedRootFingerprints: [fp],
      nowUtc: "20261225000000Z",
    });
    expect(report.allCryptographicallyVerified).toBe(true);
    expect(decoded).toEqual([fp, "20261225000000Z"]);
  });

  it("#589 preserves title & author across repeated PDF/A-2b conversions", () => {
    const src = buildPdf(
      [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
        "4 0 obj\n<< /Title (Contract) /Author (Kim) >>\nendobj\n",
      ],
      "/Info 4 0 R ",
    );
    const first = convertToPdfA2b(src);
    const second = convertToPdfA2b(first.bytes);
    const xmp2 = readStreamForObj(second.bytes, second.metadataObjectNumber);
    expect(xmp2).toContain("Contract");
    expect(xmp2).toContain("Kim");

    // Also when /Info is completely absent and only XMP exists
    const noInfoText = decodeRawLatin1(first.bytes).replace(/\/Info\s+4\s+0\s+R\s*/, "");
    const noInfo = convertToPdfA2b(encodeRawLatin1(noInfoText));
    const xmpNoInfo = readStreamForObj(noInfo.bytes, noInfo.metadataObjectNumber);
    expect(xmpNoInfo).toContain("Contract");
    expect(xmpNoInfo).toContain("Kim");
  });

  it("#590 decodes nested parentheses and indirect /Title references", () => {
    const nested = buildPdf(
      [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
        "4 0 obj\n<< /Title (My (Final) Contract) >>\nendobj\n",
      ],
      "/Info 4 0 R ",
    );
    const res1 = convertToPdfA2b(nested);
    expect(readStreamForObj(res1.bytes, res1.metadataObjectNumber)).toContain(
      "My (Final) Contract",
    );

    const indirect = buildPdf(
      [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
        "4 0 obj\n<< /Title 5 0 R >>\nendobj\n",
        "5 0 obj\n(Contract)\nendobj\n",
      ],
      "/Info 4 0 R ",
    );
    const res2 = convertToPdfA2b(indirect);
    expect(readStreamForObj(res2.bytes, res2.metadataObjectNumber)).toContain(
      '<rdf:li xml:lang="x-default">Contract</rdf:li>',
    );
  });

  it("#591 does not mark PDF as tagged when /StructTreeRoot only appears in title text", () => {
    const pdf = buildPdf(
      [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
        "4 0 obj\n<< /Title (Guide to /StructTreeRoot) >>\nendobj\n",
      ],
      "/Info 4 0 R ",
    );
    const res = convertToPdfA2b(pdf);
    expect(decodeRawLatin1(res.bytes)).not.toContain("/MarkInfo << /Marked true >>");
  });

  it("#593 preserves original signed bytes when clean and blocks silent invalidation when dirty", () => {
    const signed = encodeRawLatin1(
      "%PDF-1.7\n1 0 obj << /Type /Sig /ByteRange [0 1 2 3] >> endobj\n%%EOF",
    );
    const passthrough = resolveSignedPdfSaveBytes(signed, false, undefined);
    expect(passthrough).not.toBeNull();
    expect(new Uint8Array(passthrough as ArrayBuffer)).toEqual(signed);

    expect(() => resolveSignedPdfSaveBytes(signed, true, undefined)).toThrow(/invalidate them/);
    expect(resolveSignedPdfSaveBytes(signed, true, { allowBreakingSignatures: true })).toBeNull();
  });

  it("#606 generates a distinct random owner password when permissions are restricted", () => {
    const plain = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
    ]);
    for (const algorithm of ["rc4-128", "aes-128", "aes-256"] as const) {
      const a = encryptPdfBytes(plain, {
        userPassword: "userpw",
        algorithm,
        documentId: new Uint8Array(16).fill(1),
        permissions: {
          print: false,
          copy: false,
          modify: false,
          annotate: false,
        },
      });
      const b = encryptPdfBytes(plain, {
        userPassword: "userpw",
        algorithm,
        documentId: new Uint8Array(16).fill(1),
        permissions: {
          print: false,
          copy: false,
          modify: false,
          annotate: false,
        },
      });
      // Distinct random owner passwords yield distinct /O entries (never equal to userPassword).
      expect(decodeRawLatin1(a.bytes)).not.toBe(decodeRawLatin1(b.bytes));
      expect(a.permissionFlags).toBe(-3904);
    }
  }, 20_000);

  it("#612 rejects AES-256 passwords over 127 UTF-8 bytes (ASCII and Korean)", () => {
    const plain = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
    ]);
    expect(() =>
      encryptPdfBytes(plain, { userPassword: "a".repeat(127), algorithm: "aes-256" }),
    ).not.toThrow();
    expect(() =>
      encryptPdfBytes(plain, { userPassword: "a".repeat(128), algorithm: "aes-256" }),
    ).toThrow(/127-byte UTF-8/);
    // 42 Korean chars = 126 UTF-8 bytes (OK); 43 Korean chars = 129 UTF-8 bytes (rejected)
    expect(() =>
      encryptPdfBytes(plain, { userPassword: "가".repeat(42), algorithm: "aes-256" }),
    ).not.toThrow();
    expect(() =>
      encryptPdfBytes(plain, { userPassword: "가".repeat(43), algorithm: "aes-256" }),
    ).toThrow(/127-byte UTF-8/);
  }, 20_000);
});
