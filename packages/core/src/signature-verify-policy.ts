import {
  evaluatePolicyCertificate,
  isNonNegativeFiniteInt,
  isUntrustedChainStatus,
  isValidSignatureDate,
  makeIsolatedFailedSignature,
  type SignaturePolicyOptions,
  sanitizeByteRange,
  sanitizeErrorText,
} from "./signature-verify-sanitize.js";
import type {
  DocumentAdapter,
  EngineOptions,
  PdfSignatureInfo,
  PdfSignatureReport,
  SignatureVerifyOptions,
} from "./types.js";

export { isValidSignatureDate, type SignaturePolicyOptions };

export type SignatureEngineOptions = EngineOptions & SignaturePolicyOptions;

/** Signature verification report enriched with failure isolation and policy metadata (#1277, #1636). */
export interface NormalizedSignatureReport extends PdfSignatureReport {
  verificationFailed?: boolean;
  verificationError?: string;
  appliedPolicy?: SignaturePolicyOptions;
  policyReasons?: string[];
}

const SEVERE_STATUSES = new Set([
  "certificate_revoked",
  "invalid_digest",
  "invalid_signature",
  "modified_after_signing",
  "verification_failed",
]);

/** Snapshots policy fields if any are defined, returning `undefined` when all are omitted. */
export function snapshotSignaturePolicy(
  ...sources: Array<SignaturePolicyOptions | undefined>
): SignaturePolicyOptions | undefined {
  const out: SignaturePolicyOptions = {};
  for (const src of sources) {
    if (!src) continue;
    if ("minRsaKeyBits" in src && src.minRsaKeyBits !== undefined) {
      out.minRsaKeyBits = src.minRsaKeyBits;
    }
    if ("minEcKeyBits" in src && src.minEcKeyBits !== undefined) {
      out.minEcKeyBits = src.minEcKeyBits;
    }
    if ("requireRevocationCheck" in src && src.requireRevocationCheck !== undefined) {
      out.requireRevocationCheck = src.requireRevocationCheck;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Merges engine-configured trusted root CAs and signature policy with per-call options.
 * Preserves `trustedRootFingerprints` when only partial policy options are passed (#1636).
 * Returns `undefined` when neither engine nor caller specified any option (#1637).
 */
export function mergeSignatureVerifyOptions(
  activeRoots?: readonly string[],
  activePolicy?: SignaturePolicyOptions,
  options?: SignatureVerifyOptions,
): SignatureVerifyOptions | undefined {
  const roots =
    options?.trustedRootFingerprints !== undefined
      ? options.trustedRootFingerprints.slice()
      : activeRoots?.slice();
  const mergedPolicy = snapshotSignaturePolicy(activePolicy, options);
  const out: SignatureVerifyOptions = {};
  if (options?.nowUtc !== undefined) out.nowUtc = options.nowUtc;
  if (roots !== undefined) out.trustedRootFingerprints = roots;
  if (mergedPolicy?.minRsaKeyBits !== undefined) out.minRsaKeyBits = mergedPolicy.minRsaKeyBits;
  if (mergedPolicy?.minEcKeyBits !== undefined) out.minEcKeyBits = mergedPolicy.minEcKeyBits;
  if (mergedPolicy?.requireRevocationCheck !== undefined) {
    out.requireRevocationCheck = mergedPolicy.requireRevocationCheck;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function createVerificationFailedReport(
  error: unknown,
  partialSignatures: PdfSignatureInfo[] = [],
  policy?: SignaturePolicyOptions,
): NormalizedSignatureReport {
  return {
    hasSignatures: partialSignatures.length > 0,
    allValidStructure: false,
    allCryptographicallyVerified: false,
    verificationFailed: true,
    verificationError: sanitizeErrorText(error),
    ...(policy ? { appliedPolicy: policy } : {}),
    signatures: partialSignatures,
  };
}

function resolveSignatureOutcome(
  rawStatus: unknown,
  rawVerified: unknown,
  isRevoked: boolean,
  indeterminate: boolean,
  policyFailed: boolean,
): { status: string; cryptographicallyVerified: boolean } {
  const status = typeof rawStatus === "string" && rawStatus ? rawStatus : "unverified";
  if (isRevoked) return { status: "certificate_revoked", cryptographicallyVerified: false };
  if (indeterminate && (status === "valid" || status === "valid_structure")) {
    return { status: "indeterminate", cryptographicallyVerified: false };
  }
  if (indeterminate && !SEVERE_STATUSES.has(status)) {
    return { status, cryptographicallyVerified: false };
  }
  if (policyFailed) {
    return {
      status: status === "valid" ? "unverified" : status,
      cryptographicallyVerified: false,
    };
  }
  return { status, cryptographicallyVerified: !indeterminate && rawVerified === true };
}

function collectSignatureFlags(
  src: PdfSignatureInfo,
  policy: SignaturePolicyOptions | undefined,
  invalidNowUtc: boolean,
) {
  const reasons: string[] = [];
  if (invalidNowUtc) reasons.push("invalid_now_utc");
  const range = sanitizeByteRange(src.byteRange);
  if (!range.valid) reasons.push("invalid_byte_range");
  const validContentsLen = isNonNegativeFiniteInt(src.contentsByteLength);
  if (!validContentsLen) reasons.push("invalid_contents_length");
  const hasExplicitKeyPolicy =
    policy?.minRsaKeyBits !== undefined || policy?.minEcKeyBits !== undefined;
  const certEval = evaluatePolicyCertificate(src.certificate, policy, hasExplicitKeyPolicy);
  reasons.push(...certEval.reasons);
  const timestampToken = src.timestampToken ?? null;
  const badTimestamp = Boolean(timestampToken && !isValidSignatureDate(timestampToken.genTime));
  if (badTimestamp) reasons.push("invalid_timestamp_date");
  const revocationStatus = src.revocationStatus ?? "not_checked";
  const isRevoked = revocationStatus === "revoked" || src.status === "certificate_revoked";
  const revUnmet = policy?.requireRevocationCheck === true && revocationStatus !== "good";
  const untrusted = isUntrustedChainStatus(src.chainStatus);
  if (revUnmet) reasons.push("revocation_required");
  if (untrusted) reasons.push("untrusted_chain");
  return {
    reasons,
    range,
    validContentsLen,
    certEval,
    timestampToken,
    badTimestamp,
    isRevoked,
    indeterminate:
      invalidNowUtc || !range.valid || !validContentsLen || certEval.indeterminate || badTimestamp,
    policyFailed: certEval.policyFailed || revUnmet || untrusted,
  };
}

function normalizeSingleSignature(
  raw: unknown,
  fallbackIndex: number,
  policy: SignaturePolicyOptions | undefined,
  invalidNowUtc: boolean,
): { sig: PdfSignatureInfo; reasons: string[] } {
  if (!raw || typeof raw !== "object") {
    return {
      sig: makeIsolatedFailedSignature(fallbackIndex),
      reasons: ["malformed_signature_entry"],
    };
  }
  const src = raw as PdfSignatureInfo;
  const f = collectSignatureFlags(src, policy, invalidNowUtc);
  const outcome = resolveSignatureOutcome(
    src.status,
    src.cryptographicallyVerified,
    f.isRevoked,
    f.indeterminate,
    f.policyFailed,
  );
  const timestampError = f.badTimestamp
    ? (src.timestampError ?? "invalid_timestamp_date")
    : src.timestampError;
  return {
    sig: {
      ...src,
      index: isNonNegativeFiniteInt(src.index) ? src.index : fallbackIndex,
      byteRange: f.range.byteRange,
      validByteRange: Boolean(src.validByteRange) && f.range.valid,
      contentsByteLength: f.validContentsLen ? src.contentsByteLength : 0,
      status: outcome.status,
      cryptographicallyVerified: outcome.cryptographicallyVerified,
      ...(f.certEval.certificate !== undefined ? { certificate: f.certEval.certificate } : {}),
      ...(f.timestampToken !== null ? { timestampToken: f.timestampToken } : {}),
      ...(timestampError ? { timestampError } : {}),
    },
    reasons: f.reasons,
  };
}

function isSignaturePolicyCompliant(sig: PdfSignatureInfo, requireRev: boolean): boolean {
  return (
    sig.cryptographicallyVerified === true &&
    sig.status === "valid" &&
    !sig.certificate?.weakKey &&
    sig.revocationStatus !== "revoked" &&
    !isUntrustedChainStatus(sig.chainStatus) &&
    (!requireRev || sig.revocationStatus === "good")
  );
}

/**
 * Sanitizes malformed fields per signature (without aborting sibling signatures)
 * and enforces revocation/key-length policy identically on entries and summary (#1277, #1636).
 */
export function normalizeAndApplySignaturePolicy(
  report: PdfSignatureReport,
  policy?: SignaturePolicyOptions,
  invalidNowUtc = false,
): NormalizedSignatureReport {
  if (!report || typeof report !== "object" || !Array.isArray(report.signatures)) {
    return createVerificationFailedReport(
      new Error("Invalid signature verification report."),
      [],
      policy,
    );
  }
  const signatures: PdfSignatureInfo[] = [];
  const reasonSet = new Set<string>();
  for (let i = 0; i < report.signatures.length; i++) {
    try {
      const normalized = normalizeSingleSignature(report.signatures[i], i, policy, invalidNowUtc);
      signatures.push(normalized.sig);
      for (const reason of normalized.reasons) reasonSet.add(reason);
    } catch {
      signatures.push(makeIsolatedFailedSignature(i));
      reasonSet.add("signature_entry_error");
    }
  }

  const hasSignatures = signatures.length > 0;
  const requireRev = policy?.requireRevocationCheck === true;
  const priorFailed = (report as NormalizedSignatureReport).verificationFailed === true;
  return {
    ...report,
    hasSignatures,
    allValidStructure:
      hasSignatures && signatures.every((s) => s.status === "valid" || s.status === "unverified"),
    allCryptographicallyVerified:
      !priorFailed &&
      hasSignatures &&
      signatures.every((s) => isSignaturePolicyCompliant(s, requireRev)),
    ...(policy ? { appliedPolicy: policy } : {}),
    ...(reasonSet.size > 0 ? { policyReasons: [...reasonSet] } : {}),
    signatures,
  };
}

/** Tracks active document signature policy and runs adapter verification safely. */
export class EngineSignatureContext {
  roots?: string[];
  policy?: SignaturePolicyOptions;
  source?: () => SignaturePolicyOptions | undefined;

  snapshot(options: SignaturePolicyOptions): SignaturePolicyOptions | undefined {
    return snapshotSignaturePolicy(options, this.source?.());
  }

  commit(roots?: string[], policy?: SignaturePolicyOptions): void {
    this.roots = roots;
    this.policy = policy;
  }

  clear(): void {
    this.roots = undefined;
    this.policy = undefined;
  }

  verify(adapter: DocumentAdapter, options?: SignatureVerifyOptions) {
    return verifySignaturesWithPolicy(adapter, this.roots?.slice(), this.policy, options);
  }
}

/** Runs adapter signature verification with merged policy, preserved trusted CAs, and error isolation. */
export async function verifySignaturesWithPolicy(
  adapter: DocumentAdapter,
  activeRoots?: readonly string[],
  activePolicy?: SignaturePolicyOptions,
  options?: SignatureVerifyOptions,
): Promise<NormalizedSignatureReport> {
  const merged = mergeSignatureVerifyOptions(activeRoots, activePolicy, options);
  const effectivePolicy = snapshotSignaturePolicy(merged);
  const invalidNowUtc = merged?.nowUtc !== undefined && !isValidSignatureDate(merged.nowUtc);
  if (!adapter.verifySignatures) {
    return {
      hasSignatures: false,
      allValidStructure: false,
      allCryptographicallyVerified: false,
      ...(effectivePolicy ? { appliedPolicy: effectivePolicy } : {}),
      signatures: [],
    };
  }
  try {
    const rawReport = await adapter.verifySignatures(merged);
    return normalizeAndApplySignaturePolicy(rawReport, effectivePolicy, invalidNowUtc);
  } catch (err) {
    return createVerificationFailedReport(err, [], effectivePolicy);
  }
}
