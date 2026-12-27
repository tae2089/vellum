import type {
  PdfSignatureInfo,
  PdfSignatureReport,
  VellumLocale,
  VellumUiMessages,
} from "@vellum/core";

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

export const FAILURE_COPY = {
  ko: {
    verificationFailed: "서명 확인 실패",
    verificationFailedDetail: "문서 형식 오류 또는 검증 중단으로 서명 확인을 완료하지 못했습니다.",
    partialFailure: "일부 서명 확인 실패",
    indeterminate: "확인 불가",
    noSignatures: "서명 없음",
    policyLabel: "검증 정책",
    revocationRequired: "폐기 확인 필수",
    revocationPolicyUnmet: "폐기 여부 미확인 — 정책상 확인 완료로 표시할 수 없음",
    invalidFieldNotice: "잘못된 숫자 또는 날짜 값으로 확인 불가 처리됨",
  },
  en: {
    verificationFailed: "Signature Verification Failed",
    verificationFailedDetail:
      "Signature verification could not finish due to a malformed document or verification error.",
    partialFailure: "Partial verification failure",
    indeterminate: "Indeterminate",
    noSignatures: "No Signatures",
    policyLabel: "Policy",
    revocationRequired: "Revocation check required",
    revocationPolicyUnmet: "Revocation unconfirmed — cannot verify under policy",
    invalidFieldNotice: "Invalid number or date value treated as indeterminate",
  },
} as const;

export type FailureCopy = (typeof FAILURE_COPY)["ko"] | (typeof FAILURE_COPY)["en"];

export function getFailureCopy(messages: VellumUiMessages, locale?: VellumLocale): FailureCopy {
  const lang =
    locale === "ko" || locale === "en"
      ? locale
      : /[가-힣]/.test(messages.signatureDetails || messages.close || "")
        ? "ko"
        : "en";
  return FAILURE_COPY[lang];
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
