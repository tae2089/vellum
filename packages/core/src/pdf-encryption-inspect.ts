import { verifyAes256UserPassword } from "./pdf-aes-crypto.js";
import { computeFileEncryptionKey, computeUserEntry } from "./pdf-crypto.js";
import { parseIndirectObjects } from "./pdf-object-parser.js";
import { bytesEqualPrefix, classifyAccessLevel } from "./pdf-permission-access.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import type {
  PdfEncryptionAlgorithm,
  PdfEncryptionOptions,
  PdfPermissionAccessLevel,
} from "./types.js";

export type { PdfPermissionAccessLevel };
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

const SIMPLE_ESCAPES = new Map<string, number>([
  ["n", 0x0a],
  ["r", 0x0d],
  ["t", 0x09],
  ["b", 0x08],
  ["f", 0x0c],
  ["(", 0x28],
  [")", 0x29],
  ["\\", 0x5c],
]);

/** Decodes a PDF literal byte string `(...)` handling escapes, octals, and line continuations (#720, #723). */
export function decodePdfLiteralBytes(raw: string): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch !== "\\") {
      out.push(raw.charCodeAt(i) & 0xff);
      i += 1;
      continue;
    }
    const next = raw[i + 1] ?? "";
    if (next === "\r") {
      i += raw[i + 2] === "\n" ? 3 : 2;
      continue;
    }
    if (next === "\n") {
      i += 2;
      continue;
    }
    if (/[0-7]/.test(next)) {
      const oct = raw.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)?.[0] ?? next;
      out.push(Number.parseInt(oct, 8) & 0xff);
      i += 1 + oct.length;
      continue;
    }
    const mapped = SIMPLE_ESCAPES.get(next);
    out.push(mapped !== undefined ? mapped : next.charCodeAt(0) & 0xff);
    i += 2;
  }
  return new Uint8Array(out);
}

function readBalancedLiteralAfter(text: string, openIdx: number): string | null {
  if (text[openIdx] !== "(") return null;
  let i = openIdx + 1;
  let depth = 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    i += 1;
  }
  return depth === 0 ? text.slice(openIdx + 1, i - 1) : null;
}

/** Extracts raw bytes of a PDF dictionary entry encoded as either `<hex>` or `(...)` (#720). */
export function readPdfStringEntryBytes(dictText: string, key: string): Uint8Array | null {
  const re = new RegExp(`${key}\\s*(<(?!<)|\\()`);
  const match = re.exec(dictText);
  if (!match?.[1]) return null;
  const start = match.index + match[0].length - 1;
  if (match[1] === "<") {
    const end = dictText.indexOf(">", start + 1);
    if (end < 0) return null;
    return hexToBytes(dictText.slice(start + 1, end));
  }
  const lit = readBalancedLiteralAfter(dictText, start);
  return lit !== null ? decodePdfLiteralBytes(lit) : null;
}

function readLastTrailerFirstIdBytes(fullText: string): Uint8Array | null {
  const matches = [...fullText.matchAll(/\/ID\s*\[\s*(<|\()/g)];
  const last = matches.at(-1);
  if (!last?.[1] || last.index === undefined) return null;
  const start = last.index + last[0].length - 1;
  if (last[1] === "<") {
    const end = fullText.indexOf(">", start + 1);
    return end >= 0 ? hexToBytes(fullText.slice(start + 1, end)) : null;
  }
  const lit = readBalancedLiteralAfter(fullText, start);
  return lit !== null ? decodePdfLiteralBytes(lit) : null;
}

function locateEncryptDict(pdfBytes: Uint8Array): { fullText: string; dictText: string } | null {
  const fullText = decodeRawLatin1(pdfBytes);
  const encRef = [...fullText.matchAll(/\/Encrypt\s+(\d+)\s+\d+\s+R/g)].at(-1)?.[1];
  if (!encRef) return null;
  const encObjNum = Number.parseInt(encRef, 10);
  if (!Number.isFinite(encObjNum)) return null;
  const objects = parseIndirectObjects(pdfBytes);
  for (let i = objects.length - 1; i >= 0; i--) {
    const obj = objects[i];
    if (obj?.objectNumber === encObjNum) {
      return { fullText, dictText: decodeRawLatin1(obj.bodyBytes) };
    }
  }
  return { fullText, dictText: "" };
}

/**
 * Classifies an encrypted PDF session into three explicit states (#1331):
 * - `"owner"`: verified against the document's owner password entry (`/O`)
 * - `"user"`: verified against the document's user password entry (`/U`)
 * - `"unknown"`: owner/user status could not be verified (keep document restrictions)
 */
export function inspectPdfPermissionAccessLevel(
  pdfBytes: Uint8Array,
  password: string | undefined,
): PdfPermissionAccessLevel {
  const located = locateEncryptDict(pdfBytes);
  if (!located?.dictText) return "unknown";
  const { fullText, dictText } = located;
  const uBytes = readPdfStringEntryBytes(dictText, "\\/U");
  if (!uBytes) return "unknown";
  return classifyAccessLevel({
    algorithm: detectEncryptionAlgorithm(dictText),
    dictText,
    password,
    uBytes,
    ownerBytes: readPdfStringEntryBytes(dictText, "\\/O"),
    rawId: readLastTrailerFirstIdBytes(fullText),
  });
}

/**
 * Returns `true` when an encrypted PDF was opened with the owner password (or when the
 * password role cannot be verified unambiguously), preventing silent user-password
 * overwrites during re-encryption (#682, #720).
 */
export function isOpenedWithOwnerPassword(
  pdfBytes: Uint8Array,
  password: string | undefined,
): boolean {
  if (!password) return false;
  const located = locateEncryptDict(pdfBytes);
  if (!located) return false;
  if (!located.dictText) return true;
  const { fullText, dictText } = located;
  const algorithm = detectEncryptionAlgorithm(dictText);
  const uBytes = readPdfStringEntryBytes(dictText, "\\/U");
  if (!uBytes) return true;
  if (algorithm === "aes-256") {
    return !verifyAes256UserPassword(password, uBytes);
  }
  const ownerBytes = readPdfStringEntryBytes(dictText, "\\/O");
  const rawId = readLastTrailerFirstIdBytes(fullText);
  if (!ownerBytes || !rawId) return true;
  const pMatch = /\/P\s+(-?\d+)/.exec(dictText);
  const pFlags = pMatch?.[1] ? Number.parseInt(pMatch[1], 10) | 0 : -4;
  const docId = rawId.subarray(0, 16);
  const expectedU = computeUserEntry(
    computeFileEncryptionKey(password, ownerBytes, pFlags, docId),
    docId,
  );
  return !bytesEqualPrefix(expectedU, uBytes, 16);
}

export interface DocumentPermissionSummary {
  permissions: PdfPermissions;
  permissionFlags: number;
  hasRestrictions: boolean;
  /** True only when verified as owner access; `false` for both `"user"` and `"unknown"` (#1331). */
  openedWithOwnerPassword: boolean;
  /** Three-state access classification: `"owner" | "user" | "unknown"` (#1331). */
  accessLevel: PdfPermissionAccessLevel;
}

/**
 * Returns effective PDF encryption permission metadata and verified access level (#988, #1331).
 * Note: PDF permissions are advisory UI hints, not DRM.
 */
export function getDocumentPermissionSummary(
  pdfBytes: Uint8Array,
  password?: string,
): DocumentPermissionSummary | null {
  const info = inspectPdfEncryption(pdfBytes);
  if (!info) return null;
  const accessLevel = inspectPdfPermissionAccessLevel(pdfBytes, password);
  return {
    permissions: info.permissions,
    permissionFlags: info.permissionFlags,
    hasRestrictions: info.hasRestrictions,
    openedWithOwnerPassword: accessLevel === "owner",
    accessLevel,
  };
}

export interface DocumentPermissionStateInput {
  permissions?: PdfPermissions;
  openedWithOwnerPassword?: boolean;
  permissionAccessLevel?: PdfPermissionAccessLevel;
}

/**
 * Resolves the three-state access level (`"owner" | "user" | "unknown"`) from document metadata,
 * or `null` when the document carries no encryption permission flags (#1331).
 */
export function resolvePermissionAccessLevel(
  info: DocumentPermissionStateInput | null | undefined,
): PdfPermissionAccessLevel | null {
  if (!info?.permissions) return null;
  if (
    info.permissionAccessLevel === "owner" ||
    info.permissionAccessLevel === "user" ||
    info.permissionAccessLevel === "unknown"
  ) {
    return info.permissionAccessLevel;
  }
  if (info.openedWithOwnerPassword === true) return "owner";
  if (info.openedWithOwnerPassword === false) return "user";
  return "unknown";
}

export interface EffectiveUiPermissions {
  canPrint: boolean;
  canCopy: boolean;
  canModify: boolean;
  canAnnotate: boolean;
}

/**
 * Resolves UI action flags from `DocumentInfo` permissions when `respectPermissions` is enabled (#988, #1331).
 * Defaults to allowing all actions when `respectPermissions` is `false` or the document is unencrypted.
 * Both `"user"` and `"unknown"` access levels preserve the document's recorded restrictions.
 */
export function resolveEffectiveUiPermissions(
  info: DocumentPermissionStateInput | null | undefined,
  respectPermissions = false,
): EffectiveUiPermissions {
  if (!respectPermissions || !info?.permissions) {
    return { canPrint: true, canCopy: true, canModify: true, canAnnotate: true };
  }
  if (resolvePermissionAccessLevel(info) === "owner") {
    return { canPrint: true, canCopy: true, canModify: true, canAnnotate: true };
  }
  return {
    canPrint: info.permissions.print !== false,
    canCopy: info.permissions.copy !== false,
    canModify: info.permissions.modify !== false,
    canAnnotate: info.permissions.annotate !== false,
  };
}
