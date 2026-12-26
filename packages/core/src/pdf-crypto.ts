import { rc4TransformWithWasmFallback } from "./adapters/binary-wasm-helpers.js";
import type { PdfEncryptionPermissions } from "./types.js";

/** Standard 32-byte PDF password padding string (PDF 1.7 Section 7.6.3.3). */
export const PDF_PASSWORD_PADDING = new Uint8Array([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

const MD5_SHIFTS = new Uint8Array([
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14,
  20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6,
  10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
]);

const MD5_K = new Uint32Array([
  0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
  0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
  0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
  0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
  0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
  0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
  0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
  0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
]);

function rotl32(value: number, shift: number): number {
  return ((value << shift) | (value >>> (32 - shift))) >>> 0;
}

function md5Round(i: number, b: number, c: number, d: number): { f: number; g: number } {
  if (i < 16) {
    return { f: (b & c) | (~b & d), g: i };
  }
  if (i < 32) {
    return { f: (d & b) | (~d & c), g: (5 * i + 1) & 15 };
  }
  if (i < 48) {
    return { f: b ^ c ^ d, g: (3 * i + 5) & 15 };
  }
  return { f: c ^ (b | ~d), g: (7 * i) & 15 };
}

/** Pure RFC 1321 MD5 digest returning 16 raw bytes. */
export function md5Bytes(input: Uint8Array): Uint8Array {
  const bitLen = input.length * 8;
  const paddedLen = ((input.length + 8) >> 6) * 64 + 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(input);
  padded[input.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLen >>> 0, true);
  view.setUint32(paddedLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const block = new Uint32Array(16);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let j = 0; j < 16; j++) {
      block[j] = view.getUint32(offset + j * 4, true);
    }
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i++) {
      const { f, g } = md5Round(i, b, c, d);
      const temp = d;
      d = c;
      c = b;
      const sum = (a + f + (MD5_K[i] ?? 0) + (block[g] ?? 0)) >>> 0;
      b = (b + rotl32(sum, MD5_SHIFTS[i] ?? 0)) >>> 0;
      a = temp;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);
  return out;
}

/** Pure RC4 stream cipher (symmetric encrypt/decrypt) with optional WASM offload for large inputs. */
export function rc4Transform(key: Uint8Array, data: Uint8Array): Uint8Array {
  return rc4TransformWithWasmFallback(key, data, () => rc4TransformJs(key, data));
}

function rc4TransformJs(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    s[i] = i;
  }
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + (s[i] ?? 0) + (key[i % key.length] ?? 0)) & 0xff;
    const tmp = s[i] ?? 0;
    s[i] = s[j] ?? 0;
    s[j] = tmp;
  }

  const output = new Uint8Array(data.length);
  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k++) {
    i = (i + 1) & 0xff;
    j = (j + (s[i] ?? 0)) & 0xff;
    const tmp = s[i] ?? 0;
    s[i] = s[j] ?? 0;
    s[j] = tmp;
    const keystream = s[((s[i] ?? 0) + (s[j] ?? 0)) & 0xff] ?? 0;
    output[k] = (data[k] ?? 0) ^ keystream;
  }
  return output;
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, "0");
  }
  return hex;
}

export function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) {
    total += p.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export function padPdfPassword(password: string): Uint8Array {
  const raw = new TextEncoder().encode(password);
  const out = new Uint8Array(32);
  const copyLen = Math.min(raw.length, 32);
  out.set(raw.subarray(0, copyLen), 0);
  if (copyLen < 32) {
    out.set(PDF_PASSWORD_PADDING.subarray(0, 32 - copyLen), copyLen);
  }
  return out;
}

/**
 * Computes the signed 32-bit PDF `/P` permission bitmask (PDF 1.7 Table 22, Revision 3).
 */
export function computePdfPermissionFlags(permissions: PdfEncryptionPermissions = {}): number {
  let flags = 0xfffff0c0;
  if (permissions.print !== false) {
    flags |= 0x0004 | 0x0800;
  }
  if (permissions.modify === true) {
    flags |= 0x0008;
  }
  if (permissions.copy !== false) {
    flags |= 0x0010 | 0x0200;
  }
  if (permissions.annotate === true) {
    flags |= 0x0020 | 0x0100;
  }
  return flags | 0;
}

function xorKey(key: Uint8Array, round: number): Uint8Array {
  const next = new Uint8Array(key.length);
  for (let i = 0; i < key.length; i++) {
    next[i] = (key[i] ?? 0) ^ round;
  }
  return next;
}

/** PDF 1.7 Algorithm 3 (Revision 3, 128-bit): compute `/O` (32 bytes). */
export function computeOwnerEntry(userPassword: string, ownerPassword?: string): Uint8Array {
  const paddedOwner = padPdfPassword(
    ownerPassword && ownerPassword.length > 0 ? ownerPassword : userPassword,
  );
  let hash = md5Bytes(paddedOwner);
  for (let i = 0; i < 50; i++) {
    hash = md5Bytes(hash);
  }
  const paddedUser = padPdfPassword(userPassword);
  let result = rc4Transform(hash, paddedUser);
  for (let round = 1; round <= 19; round++) {
    result = rc4Transform(xorKey(hash, round), result);
  }
  return result;
}

/** PDF 1.7 Algorithm 2 (Revision 3, 128-bit): compute 16-byte file encryption key. */
export function computeFileEncryptionKey(
  userPassword: string,
  ownerEntry: Uint8Array,
  permissionFlags: number,
  documentId: Uint8Array,
): Uint8Array {
  const paddedUser = padPdfPassword(userPassword);
  const pBytes = new Uint8Array(4);
  new DataView(pBytes.buffer).setInt32(0, permissionFlags, true);

  let hash = md5Bytes(concatBytes([paddedUser, ownerEntry, pBytes, documentId]));
  for (let i = 0; i < 50; i++) {
    hash = md5Bytes(hash);
  }
  return hash;
}

/** PDF 1.7 Algorithm 5 (Revision 3, 128-bit): compute `/U` (32 bytes). */
export function computeUserEntry(fileKey: Uint8Array, documentId: Uint8Array): Uint8Array {
  const digest = md5Bytes(concatBytes([PDF_PASSWORD_PADDING, documentId]));
  let encrypted = rc4Transform(fileKey, digest);
  for (let round = 1; round <= 19; round++) {
    encrypted = rc4Transform(xorKey(fileKey, round), encrypted);
  }
  const out = new Uint8Array(32);
  out.set(encrypted, 0);
  return out;
}

/** PDF 1.7 Algorithm 1: derive per-object RC4 key (16 bytes for 128-bit file key). */
export function deriveObjectKey(
  fileKey: Uint8Array,
  objectNumber: number,
  generationNumber: number,
): Uint8Array {
  const suffix = new Uint8Array([
    objectNumber & 0xff,
    (objectNumber >> 8) & 0xff,
    (objectNumber >> 16) & 0xff,
    generationNumber & 0xff,
    (generationNumber >> 8) & 0xff,
  ]);
  return md5Bytes(concatBytes([fileKey, suffix]));
}
