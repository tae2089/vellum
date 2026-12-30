import { describe, expect, it } from "vitest";
import {
  formatDiagnosticSummary,
  toVellumError,
  VellumError,
  type VellumErrorCode,
} from "../src/errors.js";
import { enMessages, formatErrorMessage, getMessages, koMessages } from "../src/i18n.js";

const ALL_ERROR_CODES: VellumErrorCode[] = [
  "COOP_COEP_MISSING",
  "WASM_LOAD_FAILED",
  "FETCH_FAILED",
  "UNSUPPORTED_FORMAT",
  "INVALID_PASSWORD",
  "DOCUMENT_OPEN_FAILED",
  "SANDBOX_CONFIGURATION",
  "SANDBOX_DISCONNECTED",
  "SANDBOX_TIMEOUT",
  "SANDBOX_REQUEST_FAILED",
  "OFFICE_WORKER_TIMEOUT",
  "OFFICE_WORKER_FAILED",
  "OFFICE_FALLBACK_LIMIT",
  "HWP_INIT_TIMEOUT",
  "HWP_REQUEST_TIMEOUT",
  "HWP_REOPEN_REQUIRED",
  "PDF_WORKER_ABORTED",
  "PDF_WORKER_ABORTED_UNSAVED",
  "OFFICE_ENCRYPTED_UNSUPPORTED",
  "PDF_TRAILER_LIMIT_EXCEEDED",
  "PDF_OBJECT_NUMBER_OUT_OF_RANGE",
  "PDF_ATTACHMENT_LIMIT_EXCEEDED",
  "PDF_METADATA_FAILED",
  "PDF_STRUCTURE_LIMIT_EXCEEDED",
  "PDF_FONT_MAPPING_LIMIT_EXCEEDED",
  "PDF_DATA_LIMIT_EXCEEDED",
  "PDF_COLOR_LIMIT_EXCEEDED",
  "HWP_PAGE_LIMIT",
  "DOCUMENT_NOT_LOADED",
  "INVALID_PAGE_INDEX",
  "INVALID_MEASUREMENT_CALIBRATION",
  "RENDER_FAILED",
  "INVALID_REGEX",
  "REGEX_LIMIT_EXCEEDED",
  "SEARCH_FAILED",
  "COPY_FAILED",
  "ANNOTATION_FAILED",
  "JPEG_STAMP_COPY_FAILED",
  "XFDF_IMPORT_FAILED",
  "PAGE_OPERATION_FAILED",
  "UNKNOWN",
];

describe("VellumError and i18n", () => {
  it("preserves error code, name, details, and cause", () => {
    const rootCause = new Error("root");
    const err = new VellumError("RENDER_FAILED", "render failed", {
      cause: rootCause,
      details: { pageIndex: 2 },
    });

    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(VellumError);
    expect(err.name).toBe("VellumError");
    expect(err.code).toBe("RENDER_FAILED");
    expect(err.details).toEqual({ pageIndex: 2 });
    expect(err.cause).toBe(rootCause);
  });

  it("converts unknown values to VellumError without double-wrapping", () => {
    const existing = new VellumError("INVALID_PASSWORD", "bad pw");
    expect(toVellumError(existing)).toBe(existing);

    const wrapped = toVellumError(new Error("boom"));
    expect(wrapped.code).toBe("UNKNOWN");
    expect(wrapped.message).toBe("boom");

    const fromString = toVellumError("string failure");
    expect(fromString.code).toBe("UNKNOWN");
    expect(fromString.message).toBe("string failure");
  });

  it("provides ko and en messages for every VellumErrorCode", () => {
    for (const code of ALL_ERROR_CODES) {
      expect(koMessages.errors[code].length).toBeGreaterThan(0);
      expect(enMessages.errors[code].length).toBeGreaterThan(0);
      expect(formatErrorMessage(code, "ko")).toBe(koMessages.errors[code]);
      expect(formatErrorMessage(code, "en")).toBe(enMessages.errors[code]);
      const error = new VellumError(code, "internal diagnostic", {
        cause: new Error("internal cause"),
        details: { field: "placeholder" },
      });
      for (const locale of ["ko", "en"] as const) {
        expect(formatDiagnosticSummary(error, locale, formatErrorMessage)).toEqual({
          code,
          locale,
          message: getMessages(locale).errors[code],
        });
      }
    }
  });

  it.each(["ko", "en"] as const)(
    "uses the safe %s search limit message for SDK diagnostics (#1484)",
    (locale) => {
      const code = "REGEX_LIMIT_EXCEEDED";
      const error = new VellumError(code, "internal search diagnostic", {
        cause: new Error("internal cause"),
        details: { query: "placeholder" },
      });
      const { ui, errors } = getMessages(locale);
      expect(errors[code]).toBe(ui.regexLimitExceeded);
      expect(errors[code]).not.toBe(errors.INVALID_REGEX);
      expect(errors[code]).not.toBe(errors.SEARCH_FAILED);
      expect(formatDiagnosticSummary(error, locale, formatErrorMessage)).toEqual({
        code,
        locale,
        message: ui.regexLimitExceeded,
      });
    },
  );

  it.each([
    ["ko", "문서 전체의 텍스트를 복사하지 못했습니다. 다시 시도해 주세요."],
    ["en", "Could not copy all the text in the document. Please try again."],
  ] as const)(
    "reports a safe %s retry message when copying a document fails (#1720)",
    (locale, message) => {
      const code = "COPY_FAILED";
      const error = new VellumError(code, "internal clipboard diagnostic", {
        cause: new Error("internal cause"),
        details: { text: "placeholder" },
      });
      expect(formatDiagnosticSummary(error, locale, formatErrorMessage)).toEqual({
        code,
        locale,
        message,
      });
    },
  );

  it("explains when edits could not be restored after reconnecting (#1264)", () => {
    expect(getMessages("ko").ui.reconnectEditsLost).toBe(
      "분리된 뷰어의 편집 내용을 복원하지 못했습니다.",
    );
    expect(getMessages("en").ui.reconnectEditsLost).toBe(
      "Could not restore edits after the viewer was disconnected.",
    );
  });

  it("merges overrides cleanly in getMessages", () => {
    const merged = getMessages("ko", {
      ui: { openFile: "문서 선택" },
      // biome-ignore lint/style/useNamingConvention: VellumErrorCode key uses CONSTANT_CASE
      errors: { RENDER_FAILED: "커스텀 렌더 오류" },
    });

    expect(merged.ui.openFile).toBe("문서 선택");
    expect(merged.ui.prev).toBe(koMessages.ui.prev);
    expect(merged.errors.RENDER_FAILED).toBe("커스텀 렌더 오류");
    expect(merged.errors.FETCH_FAILED).toBe(koMessages.errors.FETCH_FAILED);
  });
});
