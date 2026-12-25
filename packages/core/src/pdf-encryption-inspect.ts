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
