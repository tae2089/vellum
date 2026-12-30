import {
  enMessages,
  getMessages,
  koMessages,
  type PdfSignatureInfo,
  type PdfSignatureReport,
  type VellumLocale,
  type VellumUiMessages,
} from "@vellum-sdk/core";

/** Runtime-extended signature report shape carrying failure isolation and policy metadata. */
export interface SignatureReportView extends PdfSignatureReport {
  verificationFailed?: boolean;
  verificationError?: string;
  appliedPolicy?: {
    minRsaKeyBits?: number;
    minEcKeyBits?: number;
    requireRevocationCheck?: boolean;
  };
  policyReasons?: string[];
}

export interface FailureCopy {
  verificationFailed: string;
  verificationFailedDetail: string;
  partialFailure: string;
  indeterminate: string;
  noSignatures: string;
  policyLabel: string;
  revocationRequired: string;
  revocationPolicyUnmet: string;
  invalidFieldNotice: string;
}

function toFailureCopy(src: VellumUiMessages): FailureCopy {
  return {
    verificationFailed: src.sigVerificationFailed ?? "",
    verificationFailedDetail: src.sigVerificationFailedDetail ?? "",
    partialFailure: src.sigPartialFailure ?? "",
    indeterminate: src.sigIndeterminate ?? "",
    noSignatures: src.sigNoSignatures ?? "",
    policyLabel: src.sigPolicyLabel ?? "",
    revocationRequired: src.sigRevocationRequired ?? "",
    revocationPolicyUnmet: src.sigRevocationPolicyUnmet ?? "",
    invalidFieldNotice: src.sigInvalidFieldNotice ?? "",
  };
}

export const FAILURE_COPY = {
  ko: toFailureCopy(koMessages.ui),
  en: toFailureCopy(enMessages.ui),
} as const;

export function getFailureCopy(messages: VellumUiMessages, locale?: VellumLocale): FailureCopy {
  const fallback = getMessages(locale ?? "en").ui;
  return {
    verificationFailed:
      messages.sigVerificationFailed ??
      fallback.sigVerificationFailed ??
      FAILURE_COPY.en.verificationFailed,
    verificationFailedDetail:
      messages.sigVerificationFailedDetail ??
      fallback.sigVerificationFailedDetail ??
      FAILURE_COPY.en.verificationFailedDetail,
    partialFailure:
      messages.sigPartialFailure ?? fallback.sigPartialFailure ?? FAILURE_COPY.en.partialFailure,
    indeterminate:
      messages.sigIndeterminate ?? fallback.sigIndeterminate ?? FAILURE_COPY.en.indeterminate,
    noSignatures:
      messages.sigNoSignatures ?? fallback.sigNoSignatures ?? FAILURE_COPY.en.noSignatures,
    policyLabel: messages.sigPolicyLabel ?? fallback.sigPolicyLabel ?? FAILURE_COPY.en.policyLabel,
    revocationRequired:
      messages.sigRevocationRequired ??
      fallback.sigRevocationRequired ??
      FAILURE_COPY.en.revocationRequired,
    revocationPolicyUnmet:
      messages.sigRevocationPolicyUnmet ??
      fallback.sigRevocationPolicyUnmet ??
      FAILURE_COPY.en.revocationPolicyUnmet,
    invalidFieldNotice:
      messages.sigInvalidFieldNotice ??
      fallback.sigInvalidFieldNotice ??
      FAILURE_COPY.en.invalidFieldNotice,
  };
}

export function isReportFailed(report: SignatureReportView | null | undefined): boolean {
  return report?.verificationFailed === true;
}

export function isSigFailed(sig: PdfSignatureInfo): boolean {
  return sig.status === "verification_failed";
}

export function isRevoked(sig: PdfSignatureInfo): boolean {
  return sig.revocationStatus === "revoked" || sig.status === "certificate_revoked";
}

export function isCryptoInvalid(sig: PdfSignatureInfo): boolean {
  return sig.status === "invalid_digest" || sig.status === "invalid_signature";
}

export function isUntrustedChain(sig: PdfSignatureInfo): boolean {
  return Boolean(
    sig.chainStatus && sig.chainStatus !== "trusted_ca" && sig.chainStatus !== "no_certificate",
  );
}

export function isRevocationPolicyUnmet(
  sig: PdfSignatureInfo,
  policy: SignatureReportView["appliedPolicy"],
): boolean {
  return policy?.requireRevocationCheck === true && sig.revocationStatus !== "good";
}

export function isSafeNonNegInt(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0
  );
}

export function isSafePosInt(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value > 0
  );
}
