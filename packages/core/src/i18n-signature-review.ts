/** UI copy for signature verification failures/policies and annotation review actions (#4056). */
export interface SignatureReviewUiMessages {
  sigVerificationFailed?: string;
  sigVerificationFailedDetail?: string;
  sigPartialFailure?: string;
  sigIndeterminate?: string;
  sigNoSignatures?: string;
  sigPolicyLabel?: string;
  sigRevocationRequired?: string;
  sigRevocationPolicyUnmet?: string;
  sigInvalidFieldNotice?: string;
  reviewUnsupportedFormat?: string;
  reviewReplyFailed?: string;
  reviewStatusFailed?: string;
}

export const signatureReviewKoUi: Required<SignatureReviewUiMessages> = {
  sigVerificationFailed: "서명 확인 실패",
  sigVerificationFailedDetail: "문서 형식 오류 또는 검증 중단으로 서명 확인을 완료하지 못했습니다.",
  sigPartialFailure: "일부 서명 확인 실패",
  sigIndeterminate: "확인 불가",
  sigNoSignatures: "서명 없음",
  sigPolicyLabel: "검증 정책",
  sigRevocationRequired: "폐기 확인 필수",
  sigRevocationPolicyUnmet: "폐기 여부 미확인 — 정책상 확인 완료로 표시할 수 없음",
  sigInvalidFieldNotice: "잘못된 숫자 또는 날짜 값으로 확인 불가 처리됨",
  reviewUnsupportedFormat:
    "이 문서 형식에서는 기존 메모의 답글 등록 및 상태 변경을 지원하지 않습니다(읽기 전용).",
  reviewReplyFailed: "답글을 등록하지 못했습니다. 입력한 내용은 유지됩니다.",
  reviewStatusFailed: "상태를 변경하지 못했습니다. 이전 상태로 되돌렸습니다.",
};

export const signatureReviewEnUi: Required<SignatureReviewUiMessages> = {
  sigVerificationFailed: "Signature Verification Failed",
  sigVerificationFailedDetail:
    "Signature verification could not finish due to a malformed document or verification error.",
  sigPartialFailure: "Partial verification failure",
  sigIndeterminate: "Indeterminate",
  sigNoSignatures: "No Signatures",
  sigPolicyLabel: "Policy",
  sigRevocationRequired: "Revocation check required",
  sigRevocationPolicyUnmet: "Revocation unconfirmed — cannot verify under policy",
  sigInvalidFieldNotice: "Invalid number or date value treated as indeterminate",
  reviewUnsupportedFormat:
    "Replies and status changes are read-only and not supported for this document format.",
  reviewReplyFailed: "Could not post the reply. Your draft has been kept.",
  reviewStatusFailed: "Could not update status. Reverted to the previous value.",
};
