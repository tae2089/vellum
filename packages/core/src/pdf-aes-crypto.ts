import { VellumError } from "./errors.js";
import { concatBytes, md5Bytes } from "./pdf-crypto.js";
import { sha256Bytes, sha384Bytes, sha512Bytes } from "./pdf-sha.js";
import { encryptAesCbcWithWasm, runBinaryWithWasmFallback } from "./worker/binary-wasm-bridge.js";
import { computeHash2BWithWasm } from "./worker/compute-wasm-bridge.js";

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
  return encryptBlockExpanded(rk, nr, block);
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
  prev.set(iv.subarray(0, 16), 0);
  const xored = new Uint8Array(16);

  for (let off = 0; off < plaintext.length; off += 16) {
    for (let i = 0; i < 16; i++) {
      xored[i] = (plaintext[off + i] ?? 0) ^ (prev[i] ?? 0);
    }
    const enc = encryptBlockExpanded(rk, nr, xored);
    out.set(enc, off);
    prev.set(enc, 0);
  }
  return out;
}

/** Generates a cryptographically random byte buffer of the requested length. */
export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
}

/** Encrypts data with AES-128/256 CBC + PKCS#7 padding, prepending the 16-byte IV. */
export function aesCbcEncryptPkcs7(
  key: Uint8Array,
  plaintext: Uint8Array,
  iv: Uint8Array = randomBytes(16),
): Uint8Array {
  const tsEncrypt = (): Uint8Array => {
    const padLen = 16 - (plaintext.length % 16);
    const padded = new Uint8Array(plaintext.length + padLen);
    padded.set(plaintext, 0);
    padded.fill(padLen, plaintext.length);
    const ct = aesCbcEncryptNoPad(key, iv, padded);
    return concatBytes([iv.subarray(0, 16), ct]);
  };
  if ((key.length !== 16 && key.length !== 32) || iv.length < 16) {
    return tsEncrypt();
  }
  const iv16 = iv.subarray(0, 16);
  return runBinaryWithWasmFallback(
    plaintext.byteLength,
    (mod) => encryptAesCbcWithWasm(key, iv16, plaintext, mod),
    tsEncrypt,
  ).data;
}

/** PDF 1.7 Algorithm 1 (AES-128, V=4/R=4): derive per-object 16-byte key with `sAlT` suffix. */
export function deriveAes128ObjectKey(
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
    0x73,
    0x41,
    0x6c,
    0x54,
  ]);
  return md5Bytes(concatBytes([fileKey, suffix]));
}

const UTF8_ENCODER = new TextEncoder();

export function encodePasswordMax127(password: string): Uint8Array {
  const encoded = UTF8_ENCODER.encode(password);
  return encoded.length > 127 ? encoded.subarray(0, 127) : encoded;
}

/** Rejects AES-256 passwords exceeding PDF 2.0's 127-byte UTF-8 limit before saving (#612). */
export function assertAes256PasswordLength(password: string | undefined, label: string): void {
  if (!password) return;
  if (UTF8_ENCODER.encode(password).length > 127) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `AES-256 ${label} password exceeds the PDF 2.0 127-byte UTF-8 limit.`,
    );
  }
}

/** ISO 32000-2 Algorithm 2.B hardened password hash (PDF 2.0, R=6). */
export function computeHash2B(
  passwordBytes: Uint8Array,
  salt8: Uint8Array,
  uEntry48: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const pwd = passwordBytes.length > 127 ? passwordBytes.subarray(0, 127) : passwordBytes;
  try {
    const wasmHash = computeHash2BWithWasm(pwd, salt8, uEntry48);
    if (wasmHash !== null) return wasmHash;
  } catch {
    // Fall back to pure-TS Algorithm 2.B below.
  }
  let k = sha256Bytes(concatBytes([pwd, salt8, uEntry48]));
  let round = 0;
  let e: Uint8Array = new Uint8Array(0);

  while (round < 64 || (e[e.length - 1] ?? 0) > round - 32) {
    const unit = concatBytes([pwd, k, uEntry48]);
    const k1 = new Uint8Array(unit.length * 64);
    for (let i = 0; i < 64; i++) {
      k1.set(unit, i * unit.length);
    }
    e = aesCbcEncryptNoPad(k.subarray(0, 16), k.subarray(16, 32), k1);
    let mod3 = 0;
    for (let i = 0; i < 16; i++) {
      mod3 = (mod3 * 256 + (e[i] ?? 0)) % 3;
    }
    k = mod3 === 0 ? sha256Bytes(e) : mod3 === 1 ? sha384Bytes(e) : sha512Bytes(e);
    round++;
  }

  return k.subarray(0, 32);
}

export interface Aes256SecurityEntries {
  fileKey: Uint8Array;
  userEntry: Uint8Array;
  userEncryptedKey: Uint8Array;
  ownerEntry: Uint8Array;
  ownerEncryptedKey: Uint8Array;
  permsEntry: Uint8Array;
}

export interface Aes256DeterministicEntropy {
  fileKey: Uint8Array;
  uValSalt: Uint8Array;
  uKeySalt: Uint8Array;
  oValSalt: Uint8Array;
  oKeySalt: Uint8Array;
  permsRand: Uint8Array;
}

/** ISO 32000-2 Algorithms 8, 9, and 10: compute `/U`, `/UE`, `/O`, `/OE`, `/Perms` for AES-256 (V=5/R=6). */
export function buildAes256SecurityEntries(
  userPassword: string,
  ownerPassword: string | undefined,
  permissionFlags: number,
  entropy?: Aes256DeterministicEntropy,
): Aes256SecurityEntries {
  const fileKey = entropy?.fileKey ?? randomBytes(32);
  const uValSalt = entropy?.uValSalt ?? randomBytes(8);
  const uKeySalt = entropy?.uKeySalt ?? randomBytes(8);
  const oValSalt = entropy?.oValSalt ?? randomBytes(8);
  const oKeySalt = entropy?.oKeySalt ?? randomBytes(8);
  const permsRand = entropy?.permsRand ?? randomBytes(4);
  const zeroIv = new Uint8Array(16);

  assertAes256PasswordLength(userPassword, "user");
  assertAes256PasswordLength(ownerPassword, "owner");
  const uPwd = encodePasswordMax127(userPassword);
  const oPwd = encodePasswordMax127(
    ownerPassword && ownerPassword.length > 0 ? ownerPassword : userPassword,
  );

  const uHash = computeHash2B(uPwd, uValSalt);
  const userEntry = concatBytes([uHash, uValSalt, uKeySalt]);
  const userEncryptedKey = aesCbcEncryptNoPad(computeHash2B(uPwd, uKeySalt), zeroIv, fileKey);

  const oHash = computeHash2B(oPwd, oValSalt, userEntry);
  const ownerEntry = concatBytes([oHash, oValSalt, oKeySalt]);
  const ownerEncryptedKey = aesCbcEncryptNoPad(
    computeHash2B(oPwd, oKeySalt, userEntry),
    zeroIv,
    fileKey,
  );

  const permsPlain = new Uint8Array(16);
  new DataView(permsPlain.buffer).setInt32(0, permissionFlags, true);
  permsPlain.set([0xff, 0xff, 0xff, 0xff, 0x54, 0x61, 0x64, 0x62], 4);
  permsPlain.set(permsRand.subarray(0, 4), 12);
  const permsEntry = aesEcbEncryptBlock(fileKey, permsPlain);

  return { fileKey, userEntry, userEncryptedKey, ownerEntry, ownerEncryptedKey, permsEntry };
}

/** Checks whether `password` matches the AES-256 (V=5/R=6) `/U` user password entry (#682). */
export function verifyAes256UserPassword(password: string, uEntry: Uint8Array): boolean {
  if (uEntry.length < 40) return false;
  const pwdBytes = encodePasswordMax127(password);
  const expectedHash = computeHash2B(pwdBytes, uEntry.subarray(32, 40));
  for (let i = 0; i < 32; i++) {
    if ((expectedHash[i] ?? 0) !== (uEntry[i] ?? 0)) return false;
  }
  return true;
}
