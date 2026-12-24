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
