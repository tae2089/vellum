export interface SignerWorkflowUiMessages {
  signerNotConfigured: string;
  noSignerWorkflow: string;
  signerWorkflowAriaLabel: string;
  /** {mode} is signerWorkflowSequential or signerWorkflowParallel. */
  signerWorkflowTitle: string;
  signerWorkflowSequential: string;
  signerWorkflowParallel: string;
  /** {completed} and {required} are counts. */
  signerWorkflowProgress: string;
  signerStatusCompleted: string;
  signerStatusActive: string;
  signerStatusWaiting: string;
  signerFieldTypeSignature: string;
  signerFieldTypeInitial: string;
  signerFieldTypeDate: string;
  /** {page} is the 1-based page number. */
  signerFieldPage: string;
  signerFieldSigned: string;
  signerFieldActionSignature: string;
  signerFieldActionInitial: string;
  signerFieldActionDate: string;
  signerFieldSigning: string;
  signerSkipOptional: string;
}

export const signerWorkflowKoUi: SignerWorkflowUiMessages = {
  signerNotConfigured: "이 뷰어에서는 서명 워크플로가 설정되지 않았습니다.",
  noSignerWorkflow: "설정된 서명 워크플로가 없습니다.",
  signerWorkflowAriaLabel: "다중 서명 절차",
  signerWorkflowTitle: "서명 절차 ({mode})",
  signerWorkflowSequential: "순차",
  signerWorkflowParallel: "병렬",
  signerWorkflowProgress: "{completed}/{required} 완료",
  signerStatusCompleted: "완료",
  signerStatusActive: "서명 차례",
  signerStatusWaiting: "대기 중",
  signerFieldTypeSignature: "서명",
  signerFieldTypeInitial: "이니셜",
  signerFieldTypeDate: "날짜",
  signerFieldPage: "{page}쪽",
  signerFieldSigned: "서명 완료",
  signerFieldActionSignature: "서명하기",
  signerFieldActionInitial: "이니셜 입력",
  signerFieldActionDate: "날짜 입력",
  signerFieldSigning: "서명 중...",
  signerSkipOptional: "선택 항목 건너뛰기",
};

export const signerWorkflowEnUi: SignerWorkflowUiMessages = {
  signerNotConfigured: "Signing workflow is not configured in this viewer.",
  noSignerWorkflow: "No signing workflow configured.",
  signerWorkflowAriaLabel: "Multi-Signer Workflow",
  signerWorkflowTitle: "Signing Workflow ({mode})",
  signerWorkflowSequential: "Sequential",
  signerWorkflowParallel: "Parallel",
  signerWorkflowProgress: "{completed}/{required} completed",
  signerStatusCompleted: "Completed",
  signerStatusActive: "Your Turn",
  signerStatusWaiting: "Waiting",
  signerFieldTypeSignature: "SIGNATURE",
  signerFieldTypeInitial: "INITIAL",
  signerFieldTypeDate: "DATE",
  signerFieldPage: "p.{page}",
  signerFieldSigned: "Signed",
  signerFieldActionSignature: "Sign signature",
  signerFieldActionInitial: "Sign initial",
  signerFieldActionDate: "Sign date",
  signerFieldSigning: "Signing...",
  signerSkipOptional: "Skip Optional",
};
