import { describe, expect, it } from "vitest";
import { toVellumError, VellumError, type VellumErrorCode } from "../src/errors.js";
import { enMessages, formatErrorMessage, getMessages, koMessages } from "../src/i18n.js";

const ALL_ERROR_CODES: VellumErrorCode[] = [
  "COOP_COEP_MISSING",
  "WASM_LOAD_FAILED",
  "FETCH_FAILED",
  "UNSUPPORTED_FORMAT",
  "INVALID_PASSWORD",
  "DOCUMENT_OPEN_FAILED",
  "DOCUMENT_NOT_LOADED",
  "INVALID_PAGE_INDEX",
  "RENDER_FAILED",
  "INVALID_REGEX",
  "SEARCH_FAILED",
  "ANNOTATION_FAILED",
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
    }
  });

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
