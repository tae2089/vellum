import type { VellumErrorCode } from "./errors.js";

export type VellumLocale = "ko" | "en";

export interface VellumUiMessages {
  openFile: string;
  hidePanel: string;
  showPanel: string;
  prev: string;
  next: string;
  fitWidth: string;
  rotate: string;
  print: string;
  dark: string;
  light: string;
  page: string;
  pages: string;
  outline: string;
  noOutline: string;
  loadingDocument: string;
  emptyHint: string;
  search: string;
  searchPlaceholder: string;
  noResults: string;
  close: string;
  select: string;
  highlight: string;
  rectangle: string;
  ink: string;
  note: string;
  undo: string;
  redo: string;
  exportXfdf: string;
  importXfdf: string;
  deleteAnnotation: string;
  clearAnnotations: string;
  notePlaceholder: string;
  deletePage: string;
  rotatePage: string;
  movePageUp: string;
  movePageDown: string;
  mergePdf: string;
  savePdf: string;
  signature: string;
  clearSignature: string;
  applySignature: string;
  uploadSignatureImage: string;
  drawSignatureHint: string;
  redact: string;
  applyRedactions: string;
  redacting: string;
  passwordRequired: string;
  passwordPrompt: string;
  passwordPlaceholder: string;
  incorrectPassword: string;
  unlock: string;
  cancel: string;
  downloading: string;
  underline: string;
  strikeOut: string;
  freeText: string;
  freeTextPlaceholder: string;
  flattenPdf: string;
  fitPage: string;
  viewContinuous: string;
  viewSingle: string;
  viewFacing: string;
  extractPage: string;
  redactAllMatches: string;
  wholeWord: string;
  regex: string;
  signatureValid: string;
  signatureUnverified: string;
  signatureModified: string;
  signatureInvalid: string;
  signatureRevoked: string;
  signatureDetails: string;
  signatureChain: string;
  signatureRevocation: string;
  signatureTimestamp: string;
  signedDigest: string;
  coversWholeDoc: string;
  encryptionAlgorithm: string;
  algAes256: string;
  algAes128: string;
  algRc4128: string;
  comments: string;
  allTypes: string;
  allStatuses: string;
  statusAccepted: string;
  statusRejected: string;
  statusCompleted: string;
  statusNone: string;
  replyPlaceholder: string;
  addReply: string;
  noAnnotations: string;
  stamp: string;
  watermark: string;
  stampApproved: string;
  stampConfidential: string;
  stampDraft: string;
  stampReviewed: string;
  readOnlyMode: string;
  authorRestricted: string;
  filterAuthorPlaceholder: string;
}

export interface VellumMessages {
  errors: Record<VellumErrorCode, string>;
  ui: VellumUiMessages;
}

export const koMessages: VellumMessages = {
  // biome-ignore-start lint/style/useNamingConvention: VellumErrorCode keys use CONSTANT_CASE
  errors: {
    COOP_COEP_MISSING:
      "PDF WASM 엔진은 SharedArrayBuffer가 필요합니다. 호스트 앱에 COOP(same-origin) 및 COEP(require-corp) 헤더를 설정하세요.",
    WASM_LOAD_FAILED: "Vellum WASM 엔진을 불러오지 못했습니다.",
    FETCH_FAILED: "문서 파일을 가져오지 못했습니다.",
    UNSUPPORTED_FORMAT: "지원하지 않는 문서 형식입니다.",
    INVALID_PASSWORD: "문서 비밀번호가 올바르지 않습니다.",
    DOCUMENT_OPEN_FAILED: "문서를 열지 못했습니다. 파일이 손상되었거나 비밀번호를 확인하세요.",
    DOCUMENT_NOT_LOADED: "로드된 문서가 없습니다.",
    INVALID_PAGE_INDEX: "유효하지 않은 페이지 번호입니다.",
    RENDER_FAILED: "페이지를 렌더링하지 못했습니다.",
    ANNOTATION_FAILED: "주석 작업을 처리하지 못했습니다.",
    XFDF_IMPORT_FAILED: "XFDF 주석 데이터를 불러오지 못했습니다.",
    PAGE_OPERATION_FAILED: "페이지 편집 또는 저장 작업을 처리하지 못했습니다.",
    UNKNOWN: "알 수 없는 오류가 발생했습니다.",
  },
  // biome-ignore-end lint/style/useNamingConvention: VellumErrorCode keys use CONSTANT_CASE
  ui: {
    openFile: "파일 열기",
    hidePanel: "패널 숨기기",
    showPanel: "패널 보기",
    prev: "이전",
    next: "다음",
    fitWidth: "너비 맞춤",
    rotate: "회전",
    print: "인쇄",
    dark: "다크",
    light: "라이트",
    page: "페이지",
    pages: "페이지",
    outline: "목차",
    noOutline: "목차 없음",
    loadingDocument: "문서를 불러오는 중...",
    emptyHint: "PDF 또는 이미지(PNG / JPG / WebP)를 여기에 놓거나 파일 열기를 클릭하세요.",
    search: "검색",
    searchPlaceholder: "문서 내 검색...",
    noResults: "결과 없음",
    close: "닫기",
    select: "선택",
    highlight: "하이라이트",
    rectangle: "사각형",
    ink: "펜",
    note: "메모",
    undo: "실행 취소",
    redo: "다시 실행",
    exportXfdf: "XFDF 내보내기",
    importXfdf: "XFDF 불러오기",
    deleteAnnotation: "주석 삭제",
    clearAnnotations: "주석 전체 삭제",
    notePlaceholder: "메모 내용을 입력하세요...",
    deletePage: "페이지 삭제",
    rotatePage: "페이지 회전",
    movePageUp: "위로 이동",
    movePageDown: "아래로 이동",
    mergePdf: "PDF 병합",
    savePdf: "PDF 저장",
    signature: "서명",
    clearSignature: "지우기",
    applySignature: "서명 적용",
    uploadSignatureImage: "이미지 업로드",
    drawSignatureHint: "아래 영역에 서명을 그리거나 이미지를 업로드하세요.",
    redact: "영구 삭제",
    applyRedactions: "삭제 적용",
    redacting: "적용 중...",
    passwordRequired: "비밀번호 필요",
    passwordPrompt: "이 PDF는 암호로 보호되어 있습니다. 비밀번호를 입력하세요.",
    passwordPlaceholder: "비밀번호 입력",
    incorrectPassword: "비밀번호가 올바르지 않습니다.",
    unlock: "열기",
    cancel: "취소",
    downloading: "다운로드 중...",
    underline: "밑줄",
    strikeOut: "취소선",
    freeText: "텍스트",
    freeTextPlaceholder: "텍스트를 입력하세요...",
    flattenPdf: "평탄화 저장",
    fitPage: "페이지 맞춤",
    viewContinuous: "연속 보기",
    viewSingle: "단일 페이지",
    viewFacing: "양면 보기",
    extractPage: "페이지 추출",
    redactAllMatches: "검색어 일괄 삭제",
    wholeWord: "단어 일치",
    regex: "정규식",
    signatureValid: "서명됨 (검증 완료)",
    signatureUnverified: "서명 있음 (검증 안 됨)",
    signatureModified: "서명 후 변조됨",
    signatureInvalid: "서명 형식 오류",
    signatureRevoked: "인증서 폐기됨",
    signatureDetails: "디지털 서명 정보",
    signatureChain: "체인",
    signatureRevocation: "폐기 상태",
    signatureTimestamp: "타임스탬프",
    signedDigest: "SHA-256 다이제스트",
    coversWholeDoc: "전체 문서 포함",
    encryptionAlgorithm: "암호화 알고리즘",
    algAes256: "AES-256 (PDF 2.0 권장)",
    algAes128: "AES-128 (PDF 1.7)",
    algRc4128: "RC4-128 (레거시)",
    comments: "주석",
    allTypes: "모든 유형",
    allStatuses: "모든 상태",
    statusAccepted: "승인됨",
    statusRejected: "반려됨",
    statusCompleted: "완료됨",
    statusNone: "미지정",
    replyPlaceholder: "답글 입력...",
    addReply: "답글",
    noAnnotations: "표시할 주석이 없습니다",
    stamp: "스탬프",
    watermark: "워터마크",
    stampApproved: "승인",
    stampConfidential: "대외비",
    stampDraft: "초안",
    stampReviewed: "검토완료",
    readOnlyMode: "읽기 전용 모드",
    authorRestricted: "본인 주석만 수정 가능",
    filterAuthorPlaceholder: "작성자 필터...",
  },
};

export const enMessages: VellumMessages = {
  // biome-ignore-start lint/style/useNamingConvention: VellumErrorCode keys use CONSTANT_CASE
  errors: {
    COOP_COEP_MISSING:
      "Vellum PDF WASM engine requires SharedArrayBuffer. Serve the page with COOP (same-origin) and COEP (require-corp) headers.",
    WASM_LOAD_FAILED: "Failed to load Vellum WASM engine.",
    FETCH_FAILED: "Failed to fetch document.",
    UNSUPPORTED_FORMAT: "Unsupported document format.",
    INVALID_PASSWORD: "Invalid document password.",
    DOCUMENT_OPEN_FAILED: "Failed to open document (corrupted file or invalid password).",
    DOCUMENT_NOT_LOADED: "No document loaded.",
    INVALID_PAGE_INDEX: "Invalid page index.",
    RENDER_FAILED: "Failed to render page.",
    ANNOTATION_FAILED: "Failed to process annotation operation.",
    XFDF_IMPORT_FAILED: "Failed to import XFDF annotations.",
    PAGE_OPERATION_FAILED: "Failed to complete page operation or save PDF.",
    UNKNOWN: "An unknown error occurred.",
  },
  // biome-ignore-end lint/style/useNamingConvention: VellumErrorCode keys use CONSTANT_CASE
  ui: {
    openFile: "Open File",
    hidePanel: "Hide Panel",
    showPanel: "Show Panel",
    prev: "Prev",
    next: "Next",
    fitWidth: "Fit Width",
    rotate: "Rotate",
    print: "Print",
    dark: "Dark",
    light: "Light",
    page: "Page",
    pages: "Pages",
    outline: "Outline",
    noOutline: "No outline",
    loadingDocument: "Loading document...",
    emptyHint: "Drop a PDF or image (PNG / JPG / WebP) here, or click Open File.",
    search: "Search",
    searchPlaceholder: "Search in document...",
    noResults: "No results",
    close: "Close",
    select: "Select",
    highlight: "Highlight",
    rectangle: "Rectangle",
    ink: "Ink",
    note: "Note",
    undo: "Undo",
    redo: "Redo",
    exportXfdf: "Export XFDF",
    importXfdf: "Import XFDF",
    deleteAnnotation: "Delete Annotation",
    clearAnnotations: "Clear Annotations",
    notePlaceholder: "Enter note contents...",
    deletePage: "Delete Page",
    rotatePage: "Rotate Page",
    movePageUp: "Move Up",
    movePageDown: "Move Down",
    mergePdf: "Merge PDF",
    savePdf: "Save PDF",
    signature: "Signature",
    clearSignature: "Clear",
    applySignature: "Apply Signature",
    uploadSignatureImage: "Upload Image",
    drawSignatureHint: "Draw your signature below or upload an image.",
    redact: "Redact",
    applyRedactions: "Apply Redactions",
    redacting: "Redacting...",
    passwordRequired: "Password Required",
    passwordPrompt: "This PDF is password protected. Enter the password to open it.",
    passwordPlaceholder: "Enter password",
    incorrectPassword: "Incorrect password.",
    unlock: "Unlock",
    cancel: "Cancel",
    downloading: "Downloading...",
    underline: "Underline",
    strikeOut: "Strikethrough",
    freeText: "Free Text",
    freeTextPlaceholder: "Enter text...",
    flattenPdf: "Flatten PDF",
    fitPage: "Fit Page",
    viewContinuous: "Continuous",
    viewSingle: "Single",
    viewFacing: "Facing",
    extractPage: "Extract Page",
    redactAllMatches: "Redact Matches",
    wholeWord: "Whole Word",
    regex: "Regex",
    signatureValid: "Signed (Verified)",
    signatureUnverified: "Signed (Unverified)",
    signatureModified: "Modified After Signing",
    signatureInvalid: "Invalid Signature",
    signatureRevoked: "Certificate Revoked",
    signatureDetails: "Digital Signature Details",
    signatureChain: "Chain",
    signatureRevocation: "Revocation",
    signatureTimestamp: "Timestamp",
    signedDigest: "SHA-256 Digest",
    coversWholeDoc: "Covers Whole Document",
    encryptionAlgorithm: "Encryption Algorithm",
    algAes256: "AES-256 (PDF 2.0 Recommended)",
    algAes128: "AES-128 (PDF 1.7)",
    algRc4128: "RC4-128 (Legacy)",
    comments: "Comments",
    allTypes: "All Types",
    allStatuses: "All Statuses",
    statusAccepted: "Accepted",
    statusRejected: "Rejected",
    statusCompleted: "Completed",
    statusNone: "None",
    replyPlaceholder: "Write a reply...",
    addReply: "Reply",
    noAnnotations: "No annotations to show",
    stamp: "Stamp",
    watermark: "Watermark",
    stampApproved: "APPROVED",
    stampConfidential: "CONFIDENTIAL",
    stampDraft: "DRAFT",
    stampReviewed: "REVIEWED",
    readOnlyMode: "Read-only mode",
    authorRestricted: "Only author can edit",
    filterAuthorPlaceholder: "Filter author...",
  },
};

const MESSAGE_BUNDLES: Record<VellumLocale, VellumMessages> = {
  ko: koMessages,
  en: enMessages,
};

export function getMessages(
  locale: VellumLocale = "en",
  overrides?: {
    errors?: Partial<Record<VellumErrorCode, string>>;
    ui?: Partial<VellumUiMessages>;
  },
): VellumMessages {
  const base = MESSAGE_BUNDLES[locale] ?? enMessages;
  if (!overrides) {
    return base;
  }
  return {
    errors: { ...base.errors, ...overrides.errors },
    ui: { ...base.ui, ...overrides.ui },
  };
}

export function formatErrorMessage(code: VellumErrorCode, locale: VellumLocale = "en"): string {
  const bundle = MESSAGE_BUNDLES[locale] ?? enMessages;
  return bundle.errors[code] ?? bundle.errors.UNKNOWN;
}
