import { zeroizeBytes } from "./pdf-crypto.js";

const SBOX = new Uint8Array(256);
const RCON = new Uint8Array([0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]);

function initSbox(): void {
  const rotl8 = (x: number, s: number): number => ((x << s) | (x >>> (8 - s))) & 0xff;
  let p = 1;
  let q = 1;
  do {
    p = (p ^ (p << 1) ^ (p & 0x80 ? 0x1b : 0)) & 0xff;
    q ^= q << 1;
    q ^= q << 2;
    q ^= q << 4;
    q ^= q & 0x80 ? 0x09 : 0;
    q &= 0xff;
    const xf = q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4) ^ 0x63;
    SBOX[p] = xf & 0xff;
  } while (p !== 1);
  SBOX[0] = 0x63;
}
initSbox();

function xtime(a: number): number {
  return ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;
}

const sb = (x: number): number => SBOX[x] ?? 0;

function applyKeyScheduleWord(w: Uint8Array, i: number, nk: number, rconIdx: number): number {
  const base = (i - 1) * 4;
  let t0 = w[base] ?? 0;
  let t1 = w[base + 1] ?? 0;
  let t2 = w[base + 2] ?? 0;
  let t3 = w[base + 3] ?? 0;
  let nextRcon = rconIdx;
  if (i % nk === 0) {
    const tmp = t0;
    t0 = sb(t1) ^ (RCON[rconIdx] ?? 0);
    t1 = sb(t2);
    t2 = sb(t3);
    t3 = sb(tmp);
    nextRcon++;
  } else if (nk > 6 && i % nk === 4) {
    t0 = sb(t0);
    t1 = sb(t1);
    t2 = sb(t2);
    t3 = sb(t3);
  }
  const prev = (i - nk) * 4;
  w[i * 4] = (w[prev] ?? 0) ^ t0;
  w[i * 4 + 1] = (w[prev + 1] ?? 0) ^ t1;
  w[i * 4 + 2] = (w[prev + 2] ?? 0) ^ t2;
  w[i * 4 + 3] = (w[prev + 3] ?? 0) ^ t3;
  return nextRcon;
}

function expandKey(key: Uint8Array): Uint8Array {
  const keyLen = key.length;
  if (keyLen !== 16 && keyLen !== 32) {
    throw new Error(`Unsupported AES key length: ${keyLen}`);
  }
  const nk = keyLen / 4;
  const nr = nk + 6;
  const totalBytes = 16 * (nr + 1);
  const w = new Uint8Array(totalBytes);
  w.set(key, 0);

  let rconIdx = 0;
  for (let i = nk; i < totalBytes / 4; i++) {
    rconIdx = applyKeyScheduleWord(w, i, nk, rconIdx);
  }
  return w;
}

function addRoundKey(s: Uint8Array, rk: Uint8Array, off: number): void {
  for (let i = 0; i < 16; i++) {
    s[i] = (s[i] ?? 0) ^ (rk[off + i] ?? 0);
  }
}

function shiftRows(s: Uint8Array): void {
  let t = s[1] ?? 0;
  s[1] = s[5] ?? 0;
  s[5] = s[9] ?? 0;
  s[9] = s[13] ?? 0;
  s[13] = t;

  t = s[2] ?? 0;
  s[2] = s[10] ?? 0;
  s[10] = t;
  t = s[6] ?? 0;
  s[6] = s[14] ?? 0;
  s[14] = t;

  t = s[15] ?? 0;
  s[15] = s[11] ?? 0;
  s[11] = s[7] ?? 0;
  s[7] = s[3] ?? 0;
  s[3] = t;
}

function mixColumns(s: Uint8Array): void {
  for (let c = 0; c < 4; c++) {
    const i = c * 4;
    const a0 = s[i] ?? 0;
    const a1 = s[i + 1] ?? 0;
    const a2 = s[i + 2] ?? 0;
    const a3 = s[i + 3] ?? 0;
    const t = a0 ^ a1 ^ a2 ^ a3;
    s[i] = a0 ^ t ^ xtime(a0 ^ a1);
    s[i + 1] = a1 ^ t ^ xtime(a1 ^ a2);
    s[i + 2] = a2 ^ t ^ xtime(a2 ^ a3);
    s[i + 3] = a3 ^ t ^ xtime(a3 ^ a0);
  }
}

function encryptBlockExpanded(rk: Uint8Array, nr: number, block: Uint8Array): Uint8Array {
  const s = new Uint8Array(16);
  s.set(block.subarray(0, 16), 0);
  addRoundKey(s, rk, 0);
  for (let r = 1; r < nr; r++) {
    for (let i = 0; i < 16; i++) {
      s[i] = SBOX[s[i] ?? 0] ?? 0;
    }
    shiftRows(s);
    mixColumns(s);
    addRoundKey(s, rk, r * 16);
  }
  for (let i = 0; i < 16; i++) {
    s[i] = SBOX[s[i] ?? 0] ?? 0;
  }
  shiftRows(s);
  addRoundKey(s, rk, nr * 16);
  return s;
}

/** Encrypts a single 16-byte block with AES-128 or AES-256 ECB (FIPS 197). */
export function aesEcbEncryptBlock(key: Uint8Array, block: Uint8Array): Uint8Array {
  const nr = key.length === 32 ? 14 : 10;
  const rk = expandKey(key);
  try {
    return encryptBlockExpanded(rk, nr, block);
  } finally {
    zeroizeBytes(rk);
  }
}

/** Encrypts multiple 16-byte blocks with AES-128 or AES-256 CBC (no padding). */
export function aesCbcEncryptNoPad(
  key: Uint8Array,
  iv: Uint8Array,
  plaintext: Uint8Array,
): Uint8Array {
  if (plaintext.length % 16 !== 0) {
    throw new Error("AES-CBC no-pad plaintext length must be a multiple of 16 bytes.");
  }
  const nr = key.length === 32 ? 14 : 10;
  const rk = expandKey(key);
  const out = new Uint8Array(plaintext.length);
  const prev = new Uint8Array(16);
  const xored = new Uint8Array(16);
  try {
    prev.set(iv.subarray(0, 16), 0);
    for (let off = 0; off < plaintext.length; off += 16) {
      for (let i = 0; i < 16; i++) {
        xored[i] = (plaintext[off + i] ?? 0) ^ (prev[i] ?? 0);
      }
      const enc = encryptBlockExpanded(rk, nr, xored);
      try {
        out.set(enc, off);
        prev.set(enc, 0);
      } finally {
        zeroizeBytes(enc);
      }
    }
    return out;
  } finally {
    zeroizeBytes(rk);
    zeroizeBytes(prev);
    zeroizeBytes(xored);
  }
}
