/**
 * @internal Test-only deterministic AES-CBC IV and AES-256 entropy helpers.
 * MUST NOT be re-exported from `@vellum-sdk/core` public entrypoint (`index.ts`).
 */
import {
  type Aes256SecurityEntries,
  aesCbcEncryptNoPad,
  aesEcbEncryptBlock,
  assertAes256PasswordLength,
  computeHash2B,
  encodePasswordMax127,
  randomBytes,
} from "./pdf-aes-crypto.js";
import { concatBytes, zeroizeBytes } from "./pdf-crypto.js";
import { encryptAesCbcWithWasm, runBinaryWithWasmFallback } from "./worker/binary-wasm-bridge.js";

/** @internal Deterministic entropy fixture strictly for unit testing ISO 32000-2 Algorithms 8-10. */
export interface Aes256DeterministicEntropy {
  fileKey: Uint8Array;
  uValSalt: Uint8Array;
  uKeySalt: Uint8Array;
  oValSalt: Uint8Array;
  oKeySalt: Uint8Array;
  permsRand: Uint8Array;
}

/** @internal AES-128/256-CBC PKCS#7 helper accepting an explicit IV strictly for unit tests. */
export function aesCbcEncryptPkcs7WithIvForTest(
  key: Uint8Array,
  plaintext: Uint8Array,
  iv: Uint8Array,
): Uint8Array {
  const tsEncrypt = (): Uint8Array => {
    const padLen = 16 - (plaintext.length % 16);
    const padded = new Uint8Array(plaintext.length + padLen);
    let ct: Uint8Array | undefined;
    try {
      padded.set(plaintext, 0);
      padded.fill(padLen, plaintext.length);
      ct = aesCbcEncryptNoPad(key, iv, padded);
      return concatBytes([iv.subarray(0, 16), ct]);
    } finally {
      zeroizeBytes(padded);
      zeroizeBytes(ct);
    }
  };
  if ((key.length !== 16 && key.length !== 32) || iv.length < 16) {
    return tsEncrypt();
  }
  const iv16 = new Uint8Array(iv.subarray(0, 16));
  try {
    return runBinaryWithWasmFallback(
      plaintext.byteLength,
      (mod) => encryptAesCbcWithWasm(key, iv16, plaintext, mod),
      tsEncrypt,
    ).data;
  } finally {
    zeroizeBytes(iv16);
  }
}

/** @internal Deterministic ISO 32000-2 security entries builder strictly for unit tests. */
export function buildAes256SecurityEntriesWithEntropyForTest(
  userPassword: string,
  ownerPassword: string | undefined,
  permissionFlags: number,
  entropy: Aes256DeterministicEntropy,
): Aes256SecurityEntries {
  assertAes256PasswordLength(userPassword, "user");
  assertAes256PasswordLength(ownerPassword, "owner");

  const fileKey = new Uint8Array(entropy.fileKey);
  const uValSalt = new Uint8Array(entropy.uValSalt ?? randomBytes(8));
  const uKeySalt = new Uint8Array(entropy.uKeySalt ?? randomBytes(8));
  const oValSalt = new Uint8Array(entropy.oValSalt ?? randomBytes(8));
  const oKeySalt = new Uint8Array(entropy.oKeySalt ?? randomBytes(8));
  const permsRand = new Uint8Array(entropy.permsRand ?? randomBytes(4));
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
    zeroizeBytes(uValSalt);
    zeroizeBytes(uKeySalt);
    zeroizeBytes(oValSalt);
    zeroizeBytes(oKeySalt);
    zeroizeBytes(permsRand);
    zeroizeBytes(zeroIv);
    zeroizeBytes(uPwd);
    zeroizeBytes(oPwd);
    zeroizeBytes(permsPlain);
    zeroizeBytes(uHash);
    zeroizeBytes(uKeyHash);
    zeroizeBytes(oHash);
    zeroizeBytes(oKeyHash);
  }
}
