import { computeHash2B, encodePasswordMax127, verifyAes256UserPassword } from "./pdf-aes-crypto.js";
import {
  computeFileEncryptionKey,
  computeUserEntry,
  concatBytes,
  md5Bytes,
  padPdfPassword,
  rc4Transform,
} from "./pdf-crypto.js";
import type { PdfEncryptionAlgorithm, PdfPermissionAccessLevel } from "./types.js";

export function bytesEqualPrefix(a: Uint8Array, b: Uint8Array, length: number): boolean {
  if (a.length < length || b.length < length) return false;
  for (let i = 0; i < length; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return false;
  }
  return true;
}

function xorKey(key: Uint8Array, round: number): Uint8Array {
  const next = new Uint8Array(key.length);
  for (let i = 0; i < key.length; i++) {
    next[i] = (key[i] ?? 0) ^ round;
  }
  return next;
}

/** Verifies an AES-256 (ISO 32000-2 Algorithm 9, R=6) owner password against `/O` and `/U`. */
export function verifyAes256OwnerPassword(
  password: string,
  oEntry: Uint8Array,
  uEntry: Uint8Array,
): boolean {
  if (oEntry.length < 40 || uEntry.length < 48) return false;
  const pwdBytes = encodePasswordMax127(password);
  const expectedHash = computeHash2B(pwdBytes, oEntry.subarray(32, 40), uEntry.subarray(0, 48));
  return bytesEqualPrefix(expectedHash, oEntry, 32);
}

/** Verifies an RC4-128 / AES-128 (ISO 32000-1 Algorithm 7, R=3/4) owner password. */
export function verifyRc4OrAes128OwnerPassword(
  password: string,
  ownerBytes: Uint8Array,
  uBytes: Uint8Array,
  pFlags: number,
  docId: Uint8Array,
): boolean {
  if (ownerBytes.length < 32 || uBytes.length < 16) return false;
  let ownerHash = md5Bytes(padPdfPassword(password));
  for (let i = 0; i < 50; i++) {
    ownerHash = md5Bytes(ownerHash);
  }
  let candidateUser = ownerBytes.subarray(0, 32);
  for (let round = 19; round >= 1; round--) {
    candidateUser = rc4Transform(xorKey(ownerHash, round), candidateUser);
  }
  candidateUser = rc4Transform(ownerHash, candidateUser);
  const pBytes = new Uint8Array(4);
  new DataView(pBytes.buffer).setInt32(0, pFlags, true);
  let fileKey = md5Bytes(concatBytes([candidateUser, ownerBytes.subarray(0, 32), pBytes, docId]));
  for (let i = 0; i < 50; i++) {
    fileKey = md5Bytes(fileKey);
  }
  return bytesEqualPrefix(computeUserEntry(fileKey, docId), uBytes, 16);
}

export interface VerifyAccessLevelInput {
  algorithm: PdfEncryptionAlgorithm;
  dictText: string;
  password: string | undefined;
  uBytes: Uint8Array;
  ownerBytes: Uint8Array | null;
  rawId: Uint8Array | null;
}

function verifyAes256AccessLevel(
  password: string,
  uBytes: Uint8Array,
  ownerBytes: Uint8Array | null,
): PdfPermissionAccessLevel {
  if (verifyAes256UserPassword(password, uBytes)) return "user";
  if (password && ownerBytes && verifyAes256OwnerPassword(password, ownerBytes, uBytes)) {
    return "owner";
  }
  return "unknown";
}

function verifyLegacy128AccessLevel(input: VerifyAccessLevelInput): PdfPermissionAccessLevel {
  const { dictText, uBytes, ownerBytes, rawId } = input;
  const candidate = input.password ?? "";
  const rMatch = /\/R\s+(\d+)/.exec(dictText);
  if (rMatch?.[1]) {
    const rev = Number.parseInt(rMatch[1], 10);
    if (rev !== 3 && rev !== 4) return "unknown";
  }
  if (!ownerBytes || !rawId || uBytes.length < 16 || ownerBytes.length < 32) return "unknown";
  const pMatch = /\/P\s+(-?\d+)/.exec(dictText);
  const pFlags = pMatch?.[1] ? Number.parseInt(pMatch[1], 10) | 0 : -4;
  const docId = rawId.subarray(0, 16);
  const expectedU = computeUserEntry(
    computeFileEncryptionKey(candidate, ownerBytes, pFlags, docId),
    docId,
  );
  if (bytesEqualPrefix(expectedU, uBytes, 16)) return "user";
  if (candidate && verifyRc4OrAes128OwnerPassword(candidate, ownerBytes, uBytes, pFlags, docId)) {
    return "owner";
  }
  return "unknown";
}

/**
 * Classifies an encrypted PDF session into `"owner" | "user" | "unknown"` (#1331).
 * When no password is provided, only returns `"user"` if the empty password matches `/U`.
 */
export function classifyAccessLevel(input: VerifyAccessLevelInput): PdfPermissionAccessLevel {
  return input.algorithm === "aes-256"
    ? verifyAes256AccessLevel(input.password ?? "", input.uBytes, input.ownerBytes)
    : verifyLegacy128AccessLevel(input);
}
