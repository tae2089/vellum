import { describe, expect, it } from "vitest";
import {
  aesEcbEncryptBlock,
  bytesToHex,
  computeHash2B,
  deriveAes128ObjectKey,
  encryptPdfBytes,
  sha256Bytes,
  sha384Bytes,
  sha512Bytes,
} from "../src/index.js";
import {
  aesCbcEncryptPkcs7WithIvForTest,
  buildAes256SecurityEntriesWithEntropyForTest,
} from "../src/pdf-aes-crypto-internal.js";

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const SAMPLE_PDF = new TextEncoder().encode(
  [
    "%PDF-1.7",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >> endobj",
    "4 0 obj << /Length 12 >>\nstream\nBT (Hi) Tj ET\nendstream endobj",
    "5 0 obj << /Title (Secret Title) >> endobj",
    "xref\n0 6\n0000000000 65535 f ",
    "trailer << /Size 6 /Root 1 0 R /Info 5 0 R >>",
    "startxref\n0\n%%EOF\n",
  ].join("\n"),
);

describe("pdf-sha & pdf-aes-crypto", () => {
  it("matches NIST FIPS 180-4 SHA-256, SHA-384, and SHA-512 vectors for 'abc'", () => {
    const abc = new TextEncoder().encode("abc");
    expect(bytesToHex(sha256Bytes(abc))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(bytesToHex(sha384Bytes(abc))).toBe(
      "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7",
    );
    expect(bytesToHex(sha512Bytes(abc))).toBe(
      "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
    );
  });

  it("matches NIST FIPS 197 AES-128 and AES-256 block vectors", () => {
    const pt = hexToBytes("00112233445566778899aabbccddeeff");
    const k128 = hexToBytes("000102030405060708090a0b0c0d0e0f");
    expect(bytesToHex(aesEcbEncryptBlock(k128, pt))).toBe("69c4e0d86a7b0430d8cdb78070b4c55a");

    const k256 = hexToBytes("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");
    expect(bytesToHex(aesEcbEncryptBlock(k256, pt))).toBe("8ea2b7ca516745bfeafc49904b496089");

    const iv = new Uint8Array(16).fill(0x42);
    const cbc = aesCbcEncryptPkcs7WithIvForTest(k128, new TextEncoder().encode("hello"), iv);
    expect(cbc.byteLength).toBe(32); // 16-byte IV + 16-byte PKCS#7 padded block
    expect(bytesToHex(cbc.subarray(0, 16))).toBe("42".repeat(16));
  });

  it("derives AES-128 object key with sAlT and computes deterministic Algorithm 2.B entries", () => {
    const fk = new Uint8Array(16).fill(0xaa);
    const key1 = deriveAes128ObjectKey(fk, 3, 0);
    const key2 = deriveAes128ObjectKey(fk, 4, 0);
    expect(key1.byteLength).toBe(16);
    expect(bytesToHex(key1)).not.toBe(bytesToHex(key2));

    const pwd = new TextEncoder().encode("password");
    const salt = new Uint8Array(8).fill(0x01);
    const h1 = computeHash2B(pwd, salt);
    const h2 = computeHash2B(pwd, salt);
    expect(h1.byteLength).toBe(32);
    expect(bytesToHex(h1)).toBe(bytesToHex(h2));

    const entries = buildAes256SecurityEntriesWithEntropyForTest("open", "owner", -1028, {
      fileKey: new Uint8Array(32).fill(0x11),
      uValSalt: new Uint8Array(8).fill(0x01),
      uKeySalt: new Uint8Array(8).fill(0x02),
      oValSalt: new Uint8Array(8).fill(0x03),
      oKeySalt: new Uint8Array(8).fill(0x04),
      permsRand: new Uint8Array(4).fill(0x05),
    });
    expect(entries.userEntry.byteLength).toBe(48);
    expect(entries.ownerEntry.byteLength).toBe(48);
    expect(entries.userEncryptedKey.byteLength).toBe(32);
    expect(entries.ownerEncryptedKey.byteLength).toBe(32);
    expect(entries.permsEntry.byteLength).toBe(16);
  });

  it("emits valid /Encrypt dicts and updated stream /Length for AES-128 and AES-256", () => {
    const res128 = encryptPdfBytes(SAMPLE_PDF, {
      userPassword: "pw128",
      algorithm: "aes-128",
    });
    const text128 = new TextDecoder("latin1").decode(res128.bytes);
    expect(res128.algorithm).toBe("aes-128");
    expect(text128.startsWith("%PDF-1.7\n")).toBe(true);
    expect(text128).toContain("/V 4 /R 4 /Length 128");
    expect(text128).toContain("/CFM /AESV2 /Length 16");
    expect(text128).toContain("/StmF /StdCF /StrF /StdCF");
    expect(text128).toContain("/Length 32");
    expect(text128).not.toContain("Secret Title");

    const res256 = encryptPdfBytes(SAMPLE_PDF, {
      userPassword: "pw256",
      ownerPassword: "admin",
      algorithm: "aes-256",
    });
    const text256 = new TextDecoder("latin1").decode(res256.bytes);
    expect(res256.algorithm).toBe("aes-256");
    expect(text256.startsWith("%PDF-2.0\n")).toBe(true);
    expect(text256).toContain("/V 5 /R 6 /Length 256");
    expect(text256).toContain("/CFM /AESV3 /Length 32");
    expect(text256).toContain("/OE <");
    expect(text256).toContain("/UE <");
    expect(text256).toContain("/Perms <");
    expect(text256).toContain("/Length 32");
    expect(text256).not.toContain("Secret Title");
  });
});
