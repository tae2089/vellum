import { describe, expect, it } from "vitest";
import { OfficeDocumentAdapter } from "../src/adapters/office-adapter.js";
import { formatDiagnosticSummary, VellumError } from "../src/errors.js";
import { formatErrorMessage } from "../src/i18n.js";
import { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";

const invalidPattern = "(";

describe("Search errors (#1263)", () => {
  it("preserves the Office regex diagnostic and its syntax error cause", async () => {
    const adapter = new OfficeDocumentAdapter();
    await expect(adapter.search(invalidPattern, { regex: true })).rejects.toMatchObject({
      name: "VellumError",
      code: "INVALID_REGEX",
      message: expect.stringContaining(`Invalid regex "${invalidPattern}":`),
      cause: expect.any(SyntaxError),
    });
    await expect(adapter.search(invalidPattern, { regex: false })).resolves.toEqual({
      query: invalidPattern,
      matches: [],
    });
  });

  it.each([0, 1])(
    "rejects malformed PDF regexes with search index handle %i",
    async (searchIndexHandle) => {
      const runtime = new PdfiumRuntime();
      // Validation must run before reading page text or calling either WASM module.
      Object.assign(runtime, { pdfium: {}, core: {}, docHandle: 1, searchIndexHandle });
      await expect(runtime.search(invalidPattern, { regex: true })).rejects.toThrow(
        expect.objectContaining({ code: "INVALID_REGEX", cause: expect.any(SyntaxError) }),
      );
      await expect(runtime.search("valid", { regex: true })).resolves.toEqual({
        query: "valid",
        matches: [],
      });
    },
  );

  it.each([
    {
      code: "INVALID_REGEX",
      ko: "정규식 문법이 올바르지 않습니다.",
      en: "Invalid regular expression.",
    },
    { code: "SEARCH_FAILED", ko: "검색에 실패했습니다.", en: "Search failed." },
  ] as const)("keeps $code in localized diagnostic summaries without the raw message", (entry) => {
    const error = new VellumError(entry.code, "internal search diagnostic");
    for (const locale of ["ko", "en"] as const) {
      expect(formatDiagnosticSummary(error, locale, formatErrorMessage)).toEqual({
        locale,
        code: entry.code,
        message: entry[locale],
      });
    }
  });
});
