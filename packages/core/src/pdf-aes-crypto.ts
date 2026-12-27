import { VellumError } from "./errors.js";
import { aesCbcEncryptNoPad, aesEcbEncryptBlock } from "./pdf-aes-block.js";
import { concatBytes, md5Bytes, zeroizeBytes } from "./pdf-crypto.js";
import { sha256Bytes, sha384Bytes, sha512Bytes } from "./pdf-sha.js";
import { encryptAesCbcWithWasm, runBinaryWithWasmFallback } from "./worker/binary-wasm-bridge.js";
import { computeHash2BWithWasm } from "./worker/compute-wasm-bridge.js";

export { aesCbcEncryptNoPad, aesEcbEncryptBlock };

/** Generates a cryptographically random byte buffer of the requested length. */
export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
}

/** Encrypts data with AES-128/256 CBC + PKCS#7 padding, prepending a fresh random 16-byte IV. */
export function aesCbcEncryptPkcs7(key: Uint8Array, plaintext: Uint8Array): Uint8Array {
  const iv = randomBytes(16);
  const tsEncrypt = (): Uint8Array => {
    const padLen = 16 - (plaintext.length % 16);
    const padded = new Uint8Array(plaintext.length + padLen);
    let ct: Uint8Array | undefined;
    try {
      padded.set(plaintext, 0);
      padded.fill(padLen, plaintext.length);
      ct = aesCbcEncryptNoPad(key, iv, padded);
      return concatBytes([iv, ct]);
    } finally {
      zeroizeBytes(padded);
      zeroizeBytes(ct);
    }
  };
  try {
    if (key.length !== 16 && key.length !== 32) {
      return tsEncrypt();
    }
    return runBinaryWithWasmFallback(
      plaintext.byteLength,
      (mod) => encryptAesCbcWithWasm(key, iv, plaintext, mod),
      tsEncrypt,
    ).data;
  } finally {
    zeroizeBytes(iv);
  }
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
  const combined = concatBytes([fileKey, suffix]);
  try {
    return md5Bytes(combined);
  } finally {
    zeroizeBytes(suffix);
    zeroizeBytes(combined);
  }
}

const UTF8_ENCODER = new TextEncoder();

export function encodePasswordMax127(password: string): Uint8Array {
  const encoded = UTF8_ENCODER.encode(password);
  if (encoded.length <= 127) {
    return encoded;
  }
  try {
    return new Uint8Array(encoded.subarray(0, 127));
  } finally {
    zeroizeBytes(encoded);
  }
}

/** Rejects AES-256 passwords exceeding PDF 2.0's 127-byte UTF-8 limit before saving (#612). */
export function assertAes256PasswordLength(password: string | undefined, label: string): void {
  if (!password) return;
  const encoded = UTF8_ENCODER.encode(password);
  try {
    if (encoded.length > 127) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `AES-256 ${label} password exceeds the PDF 2.0 127-byte UTF-8 limit.`,
      );
    }
  } finally {
    zeroizeBytes(encoded);
  }
}

/** ISO 32000-2 Algorithm 2.B hardened password hash (PDF 2.0, R=6). */
export function computeHash2B(
  passwordBytes: Uint8Array,
  salt8: Uint8Array,
  uEntry48: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const pwd = new Uint8Array(passwordBytes.subarray(0, Math.min(passwordBytes.length, 127)));
  let initInput: Uint8Array | undefined;
  let k: Uint8Array | undefined;
  let e: Uint8Array | undefined;
  try {
    try {
      const wasmHash = computeHash2BWithWasm(pwd, salt8, uEntry48);
      if (wasmHash !== null) return wasmHash;
    } catch {
      // Fall back to pure-TS Algorithm 2.B below.
    }
    initInput = concatBytes([pwd, salt8, uEntry48]);
    k = sha256Bytes(initInput);
    zeroizeBytes(initInput);
    initInput = undefined;

    let round = 0;
    e = new Uint8Array(0);
    while (round < 64 || (e[e.length - 1] ?? 0) > round - 32) {
      const unit = concatBytes([pwd, k, uEntry48]);
      const k1 = new Uint8Array(unit.length * 64);
      let nextE: Uint8Array | undefined;
      try {
        for (let i = 0; i < 64; i++) {
          k1.set(unit, i * unit.length);
        }
        nextE = aesCbcEncryptNoPad(k.subarray(0, 16), k.subarray(16, 32), k1);
        zeroizeBytes(e);
        e = nextE;
        nextE = undefined;
      } finally {
        zeroizeBytes(unit);
        zeroizeBytes(k1);
        zeroizeBytes(nextE);
      }
      let mod3 = 0;
      for (let i = 0; i < 16; i++) {
        mod3 = (mod3 * 256 + (e[i] ?? 0)) % 3;
      }
      const nextK = mod3 === 0 ? sha256Bytes(e) : mod3 === 1 ? sha384Bytes(e) : sha512Bytes(e);
      zeroizeBytes(k);
      k = nextK;
      round++;
    }

    return new Uint8Array(k.subarray(0, 32));
  } finally {
    zeroizeBytes(pwd);
    zeroizeBytes(initInput);
    zeroizeBytes(k);
    zeroizeBytes(e);
  }
}

export interface Aes256SecurityEntries {
  fileKey: Uint8Array;
  userEntry: Uint8Array;
  userEncryptedKey: Uint8Array;
  ownerEntry: Uint8Array;
  ownerEncryptedKey: Uint8Array;
  permsEntry: Uint8Array;
}

/** ISO 32000-2 Algorithms 8, 9, and 10: compute `/U`, `/UE`, `/O`, `/OE`, `/Perms` for AES-256 (V=5/R=6). */
export function buildAes256SecurityEntries(
  userPassword: string,
  ownerPassword: string | undefined,
  permissionFlags: number,
): Aes256SecurityEntries {
  assertAes256PasswordLength(userPassword, "user");
  assertAes256PasswordLength(ownerPassword, "owner");

  const fileKey = randomBytes(32);
  const uValSalt = randomBytes(8);
  const uKeySalt = randomBytes(8);
  const oValSalt = randomBytes(8);
  const oKeySalt = randomBytes(8);
  const permsRand = randomBytes(4);
  const zeroIv = new Uint8Array(16);
  const uPwd = encodePasswordMax127(userPassword);
  const oPwd = encodePasswordMax127(
    ownerPassword && ownerPassword.length > 0 ? ownerPassword : userPassword,
  );
  const permsPlain = new Uint8Array(16);
  let uHash: Uint8Array | undefined;
  let uKeyHash: Uint8Array | undefined;
  let oHash: Uint8Array | undefined;
  let oKeyHash: Uint8Array | undefined;

  try {
    uHash = computeHash2B(uPwd, uValSalt);
    const userEntry = concatBytes([uHash, uValSalt, uKeySalt]);
    uKeyHash = computeHash2B(uPwd, uKeySalt);
    const userEncryptedKey = aesCbcEncryptNoPad(uKeyHash, zeroIv, fileKey);

    oHash = computeHash2B(oPwd, oValSalt, userEntry);
    const ownerEntry = concatBytes([oHash, oValSalt, oKeySalt]);
    oKeyHash = computeHash2B(oPwd, oKeySalt, userEntry);
    const ownerEncryptedKey = aesCbcEncryptNoPad(oKeyHash, zeroIv, fileKey);

    new DataView(permsPlain.buffer).setInt32(0, permissionFlags, true);
    permsPlain.set([0xff, 0xff, 0xff, 0xff, 0x54, 0x61, 0x64, 0x62], 4);
    permsPlain.set(permsRand.subarray(0, 4), 12);
    const permsEntry = aesEcbEncryptBlock(fileKey, permsPlain);

    return { fileKey, userEntry, userEncryptedKey, ownerEntry, ownerEncryptedKey, permsEntry };
  } finally {
    for (const buf of [
      uValSalt,
      uKeySalt,
      oValSalt,
      oKeySalt,
      permsRand,
      zeroIv,
      uPwd,
      oPwd,
      permsPlain,
      uHash,
      uKeyHash,
      oHash,
      oKeyHash,
    ]) {
      zeroizeBytes(buf);
    }
  }
}

/** Checks whether `password` matches the AES-256 (V=5/R=6) `/U` user password entry (#682). */
export function verifyAes256UserPassword(password: string, uEntry: Uint8Array): boolean {
  if (uEntry.length < 40) return false;
  const pwdBytes = encodePasswordMax127(password);
  let expectedHash: Uint8Array | undefined;
  try {
    expectedHash = computeHash2B(pwdBytes, uEntry.subarray(32, 40));
    for (let i = 0; i < 32; i++) {
      if ((expectedHash[i] ?? 0) !== (uEntry[i] ?? 0)) return false;
    }
    return true;
  } finally {
    zeroizeBytes(pwdBytes);
    zeroizeBytes(expectedHash);
  }
}
