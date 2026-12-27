import type { PdfSignatureInfo, X509CertificateInfo } from "./types.js";

/** Configurable signature verification policy shared across SDK, viewer, React, and Vue (#1636). */
export interface SignaturePolicyOptions {
  /** Minimum accepted RSA key size in bits (default: `2048`, #902, #1636). */
  minRsaKeyBits?: number;
  /** Minimum accepted EC key size in bits (default: `256`, #902, #1636). */
  minEcKeyBits?: number;
  /** Require confirmed `"good"` revocation status before summarizing as verified (#987, #1636). */
  requireRevocationCheck?: boolean;
}

export const DEFAULT_MIN_RSA_KEY_BITS = 2048;
export const DEFAULT_MIN_EC_KEY_BITS = 256;
const MAX_ERROR_MESSAGE_LEN = 180;

function isValidCalendarDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): boolean {
  const validParts =
    Number.isInteger(year) &&
    Number.isInteger(month) &&
    Number.isInteger(day) &&
    Number.isInteger(hour) &&
    Number.isInteger(minute) &&
    Number.isInteger(second) &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= 31 &&
    hour >= 0 &&
    hour <= 23 &&
    minute >= 0 &&
    minute <= 59 &&
    second >= 0 &&
    second <= 59;
  if (!validParts) return false;
  const dt = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day &&
    dt.getUTCHours() === hour &&
    dt.getUTCMinutes() === minute &&
    dt.getUTCSeconds() === second
  );
}

function matchDateParts(
  match: RegExpExecArray,
  yearOffset = 0,
): [number, number, number, number, number, number] {
  const year = yearOffset ? Number(match[1]) + yearOffset : Number(match[1]);
  return [
    year,
    Number(match[2] ?? 1),
    Number(match[3] ?? 1),
    Number(match[4] ?? 0),
    Number(match[5] ?? 0),
    Number(match[6] ?? 0),
  ];
}

function isValidAsn1Date(trimmed: string): boolean | null {
  const utc = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(trimmed);
  if (utc) {
    const offset = Number(utc[1]) >= 50 ? 1900 : 2000;
    return isValidCalendarDate(...matchDateParts(utc, offset));
  }
  const gen = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.\d+)?Z$/.exec(trimmed);
  if (gen) return isValidCalendarDate(...matchDateParts(gen));
  return null;
}

function isValidPdfOrIsoDate(trimmed: string): boolean {
  const pdf = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:Z|[+-]\d{2}'?\d{2}'?)?$/.exec(
    trimmed,
  );
  if (pdf) return isValidCalendarDate(...matchDateParts(pdf));
  const iso =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(
      trimmed,
    );
  if (!iso) return false;
  return isValidCalendarDate(...matchDateParts(iso)) && !Number.isNaN(Date.parse(trimmed));
}

/** Validates ISO 8601, ASN.1 UTCTime/GeneralizedTime, and PDF `D:...` timestamps without throwing (#1277). */
export function isValidSignatureDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  const asn1 = isValidAsn1Date(trimmed);
  return asn1 !== null ? asn1 : isValidPdfOrIsoDate(trimmed);
}

export function isNonNegativeFiniteInt(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0
  );
}

export function isPositiveFiniteInt(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value > 0
  );
}

export function sanitizeErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "Verification failed");
  const singleLine = raw.replace(/\s+/g, " ").trim();
  if (!singleLine) return "Verification failed";
  return singleLine.length > MAX_ERROR_MESSAGE_LEN
    ? `${singleLine.slice(0, MAX_ERROR_MESSAGE_LEN)}...`
    : singleLine;
}

export function isUntrustedChainStatus(chainStatus: string | undefined): boolean {
  return Boolean(chainStatus && chainStatus !== "trusted_ca" && chainStatus !== "no_certificate");
}

export function makeIsolatedFailedSignature(index: number): PdfSignatureInfo {
  return {
    index,
    byteRange: [0, 0, 0, 0],
    validByteRange: false,
    coversWholeDocument: false,
    hasPkcs7Payload: false,
    contentsByteLength: 0,
    digestSha256: null,
    status: "verification_failed",
    cryptographicallyVerified: false,
  };
}

export function sanitizeByteRange(raw: unknown): {
  byteRange: [number, number, number, number];
  valid: boolean;
} {
  if (!Array.isArray(raw) || raw.length !== 4) {
    return { byteRange: [0, 0, 0, 0], valid: false };
  }
  const nums = [raw[0], raw[1], raw[2], raw[3]];
  if (!nums.every(isNonNegativeFiniteInt)) {
    return { byteRange: [0, 0, 0, 0], valid: false };
  }
  return { byteRange: [nums[0], nums[1], nums[2], nums[3]], valid: true };
}

export interface CertEvalResult {
  certificate?: X509CertificateInfo | null;
  indeterminate: boolean;
  policyFailed: boolean;
  reasons: string[];
}

function checkCertificateDates(cert: X509CertificateInfo, reasons: string[]): boolean {
  let bad = false;
  if (cert.notBefore && !isValidSignatureDate(cert.notBefore)) {
    reasons.push("invalid_not_before");
    bad = true;
  }
  if (cert.notAfter && !isValidSignatureDate(cert.notAfter)) {
    reasons.push("invalid_not_after");
    bad = true;
  }
  return bad;
}

function checkCertificateKeyStrength(
  cert: X509CertificateInfo,
  policy: SignaturePolicyOptions | undefined,
  hasExplicitKeyPolicy: boolean,
  reasons: string[],
): { weakKey: boolean; indeterminate: boolean; policyFailed: boolean; clearBits: boolean } {
  const minRsa = policy?.minRsaKeyBits ?? DEFAULT_MIN_RSA_KEY_BITS;
  const minEc = policy?.minEcKeyBits ?? DEFAULT_MIN_EC_KEY_BITS;
  const thresholdsValid = isPositiveFiniteInt(minRsa) && isPositiveFiniteInt(minEc);
  const bits = cert.keyBits;
  const hasRawBits = bits !== undefined && bits !== null;
  const validBits = isPositiveFiniteInt(bits);
  let indeterminate = !thresholdsValid || (hasRawBits && !validBits);
  let policyFailed = !thresholdsValid;
  if (!thresholdsValid) reasons.push("invalid_key_threshold");
  if (hasRawBits && !validBits) reasons.push("invalid_key_bits");

  let weakKey = Boolean(cert.weakKey);
  if (thresholdsValid && validBits && cert.keyAlgorithm === "RSA") {
    weakKey = bits < minRsa;
  } else if (thresholdsValid && validBits && cert.keyAlgorithm === "EC") {
    weakKey = bits < minEc;
  } else if (hasExplicitKeyPolicy) {
    indeterminate = true;
    policyFailed = true;
    reasons.push("unverifiable_key_strength");
  }
  if (weakKey) {
    policyFailed = true;
    reasons.push("weak_key");
  }
  return { weakKey, indeterminate, policyFailed, clearBits: hasRawBits && !validBits };
}

export function evaluatePolicyCertificate(
  cert: X509CertificateInfo | null | undefined,
  policy: SignaturePolicyOptions | undefined,
  hasExplicitKeyPolicy: boolean,
): CertEvalResult {
  const reasons: string[] = [];
  if (!cert) {
    return hasExplicitKeyPolicy
      ? {
          certificate: cert,
          indeterminate: true,
          policyFailed: true,
          reasons: ["missing_certificate"],
        }
      : { certificate: cert, indeterminate: false, policyFailed: false, reasons };
  }
  const badDates = checkCertificateDates(cert, reasons);
  const keyEval = checkCertificateKeyStrength(cert, policy, hasExplicitKeyPolicy, reasons);
  return {
    certificate: {
      ...cert,
      ...(keyEval.clearBits ? { keyBits: null } : {}),
      weakKey: keyEval.weakKey,
    },
    indeterminate: badDates || keyEval.indeterminate,
    policyFailed: keyEval.policyFailed,
    reasons,
  };
}
