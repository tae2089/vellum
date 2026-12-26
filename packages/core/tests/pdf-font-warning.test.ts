import { describe, expect, it } from "vitest";
import {
  documentWarnings,
  formatPdfFontWarning,
  missingPdfFontWarning,
} from "../src/document-warnings.js";
import { getMessages } from "../src/i18n.js";

describe("PDF font warnings (#1150)", () => {
  it("preserves the font name and the same visible-text caveat in both locales", () => {
    const warning = missingPdfFontWarning("한글 Gothic $&");
    expect(warning).toBe(
      "No substitute is available for the PDF font “한글 Gothic $&”. Some text may be missing.",
    );
    expect(formatPdfFontWarning(warning, getMessages("en").ui)).toBe(warning);
    expect(formatPdfFontWarning(warning, getMessages("ko").ui)).toBe(
      "PDF 글꼴 “한글 Gothic $&”의 대체 글꼴을 찾지 못해 일부 글자가 표시되지 않을 수 있습니다.",
    );
  });

  it("uses a bounded display name and preserves host-provided templates", () => {
    const messages = getMessages("ko", {
      ui: { documentWarningMessages: { [documentWarnings.pdfMissingFont]: "글꼴 “{font}”" } },
    }).ui;
    const label = (name: string) => formatPdfFontWarning(missingPdfFontWarning(name), messages);
    expect(label("  Demo\n  Sans  ")).toBe("글꼴 “Demo Sans”");
    expect(label("가".repeat(200))).toBe(`글꼴 “${"가".repeat(119)}…”`);
    expect(label("  ")).toBe("글꼴 “?”");
    expect(formatPdfFontWarning(documentWarnings.ifcEntity, messages)).toBeUndefined();
  });
});
