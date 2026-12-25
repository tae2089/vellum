import { verifyAes256UserPassword } from "./pdf-aes-crypto.js";
import { computeFileEncryptionKey, computeUserEntry } from "./pdf-crypto.js";
import { parseIndirectObjects } from "./pdf-object-parser.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import type { PdfEncryptionAlgorithm, PdfEncryptionOptions } from "./types.js";

export type PdfPermissions = NonNullable<PdfEncryptionOptions["permissions"]>;

export interface OriginalEncryptionInfo {
  algorithm: PdfEncryptionAlgorithm;
  permissions: PdfPermissions;
  permissionFlags: number;
  hasRestrictions: boolean;
}

function detectEncryptionAlgorithm(dictText: string): PdfEncryptionAlgorithm {
  if (/\/CFM\s*\/AESV3\b/.test(dictText) || /\/V\s+5\b/.test(dictText)) {
    return "aes-256";
  }
  if (/\/CFM\s*\/AESV2\b/.test(dictText) || /\/V\s+4\b/.test(dictText)) {
    return "aes-128";
  }
  return "rc4-128";
}

/**
 * Reads `/Encrypt` dictionary metadata (algorithm and `/P` permissions) from an
 * encrypted PDF without modifying the document (#651, #656).
 */
export function inspectPdfEncryption(pdfBytes: Uint8Array): OriginalEncryptionInfo | null {
  const fullText = decodeRawLatin1(pdfBytes);
  const encMatches = [...fullText.matchAll(/\/Encrypt\s+(\d+)\s+\d+\s+R/g)];
  const lastRef = encMatches[encMatches.length - 1]?.[1];
  if (!lastRef) return null;
  const encObjNum = Number.parseInt(lastRef, 10);
  if (!Number.isFinite(encObjNum)) return null;

  const objects = parseIndirectObjects(pdfBytes);
  let encObj: (typeof objects)[number] | undefined;
  for (let i = objects.length - 1; i >= 0; i--) {
    if (objects[i]?.objectNumber === encObjNum) {
      encObj = objects[i];
      break;
    }
  }
  if (!encObj) return null;

  const dictText = decodeRawLatin1(encObj.bodyBytes);
  const algorithm = detectEncryptionAlgorithm(dictText);
  const pMatch = /\/P\s+(-?\d+)/.exec(dictText);
  const rawP = pMatch?.[1] ? Number.parseInt(pMatch[1], 10) : -4;
  const permissionFlags = Number.isFinite(rawP) ? rawP | 0 : -4;
  const permissions: PdfPermissions = {
    print: (permissionFlags & 4) !== 0,
    modify: (permissionFlags & 8) !== 0,
    copy: (permissionFlags & 16) !== 0,
    annotate: (permissionFlags & 32) !== 0,
  };
  const hasRestrictions = !(
    permissions.print &&
    permissions.modify &&
    permissions.copy &&
    permissions.annotate
  );
  return { algorithm, permissions, permissionFlags, hasRestrictions };
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, "");
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

/**
 * Returns `true` when an encrypted PDF was opened with the owner password instead of
 * the user password, so callers never silently replace the user password with the owner
 * password during re-encryption (#682).
 */
export function isOpenedWithOwnerPassword(
  pdfBytes: Uint8Array,
  password: string | undefined,
): boolean {
  if (!password) return false;
  const fullText = decodeRawLatin1(pdfBytes);
  const encRef = [...fullText.matchAll(/\/Encrypt\s+(\d+)\s+\d+\s+R/g)].at(-1)?.[1];
  if (!encRef) return false;
  const encObjNum = Number.parseInt(encRef, 10);
  const objects = parseIndirectObjects(pdfBytes);
  let dictText = "";
  for (let i = objects.length - 1; i >= 0; i--) {
    const obj = objects[i];
    if (obj?.objectNumber === encObjNum) {
      dictText = decodeRawLatin1(obj.bodyBytes);
      break;
    }
  }
  if (!dictText) return false;
  const algorithm = detectEncryptionAlgorithm(dictText);
  const uHex = /\/U\s*<([0-9A-Fa-f\s]+)>/.exec(dictText)?.[1];
  if (!uHex) return false;
  const uBytes = hexToBytes(uHex);
  if (algorithm === "aes-256") {
    return !verifyAes256UserPassword(password, uBytes);
  }
  const oHex = /\/O\s*<([0-9A-Fa-f\s]+)>/.exec(dictText)?.[1];
  const idHex = [...fullText.matchAll(/\/ID\s*\[\s*<([0-9A-Fa-f\s]+)>/g)].at(-1)?.[1];
  if (!oHex || !idHex) return false;
  const pMatch = /\/P\s+(-?\d+)/.exec(dictText);
  const pFlags = pMatch?.[1] ? Number.parseInt(pMatch[1], 10) | 0 : -4;
  const ownerBytes = hexToBytes(oHex);
  const docId = hexToBytes(idHex).subarray(0, 16);
  const expectedU = computeUserEntry(
    computeFileEncryptionKey(password, ownerBytes, pFlags, docId),
    docId,
  );
  for (let i = 0; i < 16; i++) {
    if ((expectedU[i] ?? 0) !== (uBytes[i] ?? 0)) return true;
  }
  return false;
}
