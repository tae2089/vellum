import { describe, expect, it } from "vitest";
import { documentWarnings } from "../src/document-warnings.js";
import { enMessages, koMessages, type VellumUiMessages } from "../src/i18n.js";

const PROTECTION_KEYS = [
  "signedSaveConfirm",
  "savePdf",
  "editAnnotation",
  "saveAnnotationEdit",
  "moveAnnotation",
  "moveAnnotationHint",
  "annotationEditFailed",
  "genericPrintTitle",
  "reconnectEditsLost",
  "workspaceSaveFailed",
  "workspaceAnnotationsFailed",
  "workspaceRestoreIncomplete",
  "workspaceSourceFailed",
  "signatureWeakKey",
  "signatureRevocationNotChecked",
  "signatureRevocationUnknown",
  "pendingRedactionTitle",
  "pendingRedactionMessage",
  "pendingRedactionContinue",
  "pendingRedactionApply",
  "pendingRedactionKeep",
  "redactionExportStopped",
  "attachmentCountLimit",
  "attachmentReadFailed",
  "attachmentReaderStopped",
  "attachmentStoredSize",
  "confirmAttachmentDownload",
  "unsavedRedactionsWarning",
  "layerCountLimit",
  "hiddenLayersNotice",
  "contentEditSingleLineNotice",
  "contentEditApplyText",
  "contentEditImageInvalid",
  "contentEditApplyImage",
  "applyRedactions",
  "bulkRedactionConfirmTitle",
  "bulkRedactionConfirmMessage",
  "redactAllMatches",
  "noMatchesRedacted",
  "deletePageConfirmTitle",
  "deletePageConfirmMessage",
  "deletePage",
  "bulkReviewConfirmTitle",
  "bulkAcceptChangesConfirmMessage",
  "bulkRejectChangesConfirmMessage",
  "acceptAllChanges",
  "rejectAllChanges",
  "docxEditorSave",
  "docxEditorCancel",
  "encryptSave",
  "encryptPasswordRequired",
  "encryptSaveSuccess",
  "encryptSaveFailed",
  "confirmPasswordLabel",
  "passwordMismatchError",
  "passwordTooShortError",
  "confirmAction",
  "cancel",
  "close",
  "a11yDialogEscapeHint",
  "documentWarningsTitle",
  "documentWarningsShow",
  "documentWarningsHide",
  "hwpUnsavedTextWarning",
  "hwpContentLossWarning",
  "hwpContentLossNone",
  "hwpContentLossUnavailable",
] as const satisfies readonly (keyof VellumUiMessages)[];

function placeholders(message: string): string {
  // Word order may differ, but repeated references must occur equally often.
  return (message.match(/\{\{[^{}]+\}\}|\$?\{[^{}]+\}/g) ?? []).sort().join(" ");
}

function checkMessage(
  key: (typeof PROTECTION_KEYS)[number],
  ko: Partial<VellumUiMessages>,
  en: Partial<VellumUiMessages>,
): string[] {
  const issues: string[] = [];
  const korean = ko[key]?.trim();
  const english = en[key]?.trim();
  if (!korean) issues.push(`ko.${key} missing or blank`);
  if (!english) issues.push(`en.${key} missing or blank`);
  if (korean && english && placeholders(korean) !== placeholders(english)) {
    issues.push(`ko.${key} / en.${key} placeholder mismatch`);
  }
  return issues;
}

describe("Document protection messages (#1103)", () => {
  it("explains which links were omitted from an extracted copy (#1425)", () => {
    const warning = documentWarnings.omittedPageLinks;
    expect(enMessages.ui.documentWarningMessages?.[warning]).toContain("destination pages");
    expect(koMessages.ui.documentWarningMessages?.[warning]).toContain("대상 쪽");
  });

  it.each(PROTECTION_KEYS)("checks ko/en presence and placeholders for %s", (key) => {
    expect(checkMessage(key, koMessages.ui, enMessages.ui)).toEqual([]);
  });

  it("uses fixed print titles without inserting document information (#1228)", () => {
    expect(koMessages.ui.genericPrintTitle).toBe("문서");
    expect(enMessages.ui.genericPrintTitle).toBe("Document");
  });

  it("explains that a failed JPEG stamp copy never substitutes the original image (#1138)", () => {
    const ko = koMessages.errors.JPEG_STAMP_COPY_FAILED;
    const en = enMessages.errors.JPEG_STAMP_COPY_FAILED;
    expect(ko).toMatch(/도장.*JPEG 사본.*만들지 못.*원본 이미지.*대신 사용하지 않/);
    expect(en).toMatch(
      /Could not create a JPEG copy.*stamp.*original image.*not used as a fallback/,
    );
    for (const message of [ko, en]) expect(placeholders(message)).toBe("");
  });

  it("explains why editing stopped and that the original PDF is unchanged (#1403)", () => {
    const ko = koMessages.errors.PDF_TRAILER_LIMIT_EXCEEDED;
    const en = enMessages.errors.PDF_TRAILER_LIMIT_EXCEEDED;
    expect(ko).toMatch(/PDF 문서 정보.*처리 한도.*편집을 중단.*원본 파일은 변경되지 않았습니다/);
    expect(en).toMatch(
      /Editing stopped.*PDF document information.*processing limit.*original file is unchanged/,
    );
    for (const message of [ko, en]) {
      expect(placeholders(message)).toBe("");
      expect(message).not.toMatch(/\d/);
    }
  });

  it("explains the PDF object number restriction without exposing a specific number (#1321)", () => {
    const ko = koMessages.errors.PDF_OBJECT_NUMBER_OUT_OF_RANGE;
    const en = enMessages.errors.PDF_OBJECT_NUMBER_OUT_OF_RANGE;
    expect(ko).toMatch(/PDF 객체 번호.*지원 범위.*문서를 다시 쓸 수 없습니다/);
    expect(en).toMatch(/PDF object number.*outside the supported range.*cannot be rewritten/);
    for (const message of [ko, en]) {
      expect(placeholders(message)).toBe("");
      expect(message).not.toMatch(/\d/);
    }
  });

  it("explains the attachment limit consistently in the panel and API (#1486)", () => {
    for (const messages of [koMessages, enMessages]) {
      expect(messages.ui.attachmentCountLimit).toContain("256");
      expect(messages.ui.attachmentCountLimit).toBe(messages.errors.PDF_ATTACHMENT_LIMIT_EXCEEDED);
    }
  });

  it("distinguishes metadata failure from a document open failure (#1533)", () => {
    expect(koMessages.errors.PDF_METADATA_FAILED).toMatch(/레이어.*첨부.*본문.*계속/);
    expect(enMessages.errors.PDF_METADATA_FAILED).toMatch(/layers.*attachments.*still view/);
  });

  it("explains that deep PDF structures stop processing without altering the file (#1332)", () => {
    expect(koMessages.errors.PDF_STRUCTURE_LIMIT_EXCEEDED).toMatch(
      /PDF 구조.*깊어.*원본 파일.*변경되지/,
    );
    expect(enMessages.errors.PDF_STRUCTURE_LIMIT_EXCEEDED).toMatch(
      /PDF structure.*deeply nested.*original file.*unchanged/,
    );
  });

  it("explains both font mapping limits and preserves the original file (#1323)", () => {
    const ko = koMessages.errors.PDF_FONT_MAPPING_LIMIT_EXCEEDED;
    const en = enMessages.errors.PDF_FONT_MAPPING_LIMIT_EXCEEDED;
    expect(ko).toMatch(/문자 번호.*지원 범위.*문서.*글꼴 문자 대응표.*처리 한도/);
    expect(ko).toMatch(/글꼴 포함.*PDF\/A 변환.*중단.*원본 파일은 변경되지 않았습니다/);
    expect(en).toMatch(
      /character code.*supported range.*document.*font mappings.*processing limit/,
    );
    expect(en).toMatch(/Font embedding.*PDF\/A conversion stopped.*original file is unchanged/);
    for (const message of [ko, en]) {
      expect(placeholders(message)).toBe("");
      expect(message).not.toMatch(/\d/);
    }
  });

  it("explains why a PDF object or XFA form data limit stops the operation (#1324)", () => {
    const ko = koMessages.errors.PDF_DATA_LIMIT_EXCEEDED;
    const en = enMessages.errors.PDF_DATA_LIMIT_EXCEEDED;
    expect(ko).toMatch(/PDF 객체.*XFA 양식 데이터.*처리 한도.*작업을 중단/);
    expect(en).toMatch(/operation stopped.*PDF objects.*XFA form data.*processing limit/);
    for (const message of [ko, en]) {
      expect(placeholders(message)).toBe("");
      expect(message).not.toMatch(/\d/);
    }
  });

  it("explains the color and transparency processing limit without document data (#1404)", () => {
    const ko = koMessages.errors.PDF_COLOR_LIMIT_EXCEEDED;
    const en = enMessages.errors.PDF_COLOR_LIMIT_EXCEEDED;
    expect(ko).toMatch(/PDF 색상 또는 투명도.*처리 한도.*작업을 중단.*원본 파일은 변경되지/);
    expect(en).toMatch(
      /operation stopped.*PDF color or transparency.*limit.*original file is unchanged/,
    );
    for (const message of [ko, en]) {
      expect(placeholders(message)).toBe("");
      expect(message).not.toMatch(/\d/);
    }
  });

  it("names image coordinates and requires positive dimensions in both locales (#1631)", () => {
    const labels = (ui: VellumUiMessages) => [
      ui.contentEditImageLeft,
      ui.contentEditImageTop,
      ui.contentEditImageWidth,
      ui.contentEditImageHeight,
      ui.contentEditApplyImage,
    ];
    expect(labels(koMessages.ui)).toEqual([
      "왼쪽 위치",
      "위쪽 위치",
      "너비",
      "높이",
      "이미지 적용",
    ]);
    expect(labels(enMessages.ui)).toEqual(["Left", "Top", "Width", "Height", "Apply Image"]);
    expect(koMessages.ui.contentEditImageInvalid).toMatch(/유효한 숫자.*너비와 높이는 0보다 커야/);
    expect(enMessages.ui.contentEditImageInvalid).toMatch(
      /valid numbers.*width and height must be greater than 0/i,
    );
  });

  it("explains that saving retains hidden content without inserting layer or document data (#1118)", () => {
    const ko = koMessages.ui.hiddenLayersNotice;
    const en = enMessages.ui.hiddenLayersNotice;
    expect(ko).toContain("저장해도 숨긴 내용은 PDF에서 삭제되지 않습니다");
    expect(en).toContain("Saving the PDF does not remove the hidden content");
    expect(placeholders(ko)).toBe("");
    expect(placeholders(en)).toBe("");
  });

  it("warns about irreversible actions using only page numbers and counts (#1120)", () => {
    for (const { ui } of [koMessages, enMessages]) {
      expect(placeholders(ui.deletePageConfirmMessage)).toBe("{page}");
      expect(placeholders(ui.bulkRedactionConfirmMessage)).toBe("{count} {pages}");
    }
    for (const key of ["deletePageConfirmMessage", "bulkRedactionConfirmMessage"] as const) {
      expect(koMessages.ui[key]).toContain("되돌릴 수 없습니다");
      expect(enMessages.ui[key]).toContain("cannot be undone");
    }
    expect(koMessages.ui.bulkRedactionConfirmMessage).toContain("영구 삭제");
    expect(enMessages.ui.bulkRedactionConfirmMessage).toContain("Permanently remove");
  });

  it("identifies missing and whitespace-only entries by locale and key", () => {
    expect(checkMessage("cancel", {}, { cancel: " \t\n" })).toEqual([
      "ko.cancel missing or blank",
      "en.cancel missing or blank",
    ]);
  });

  it("allows reordering placeholders across languages", () => {
    const ko = { bulkRedactionConfirmMessage: "총 {pages}쪽에서 {count}건 삭제" };
    const en = { bulkRedactionConfirmMessage: "Redact {count} matches on {pages} pages" };
    expect(checkMessage("bulkRedactionConfirmMessage", ko, en)).toEqual([]);
  });

  it("flags removed, renamed and repeated placeholders without logging message content", () => {
    const ko = { deletePageConfirmMessage: "{page}쪽 삭제" };
    for (const message of ["Delete page", "Delete page {index}", "Delete page {page} ({page})"]) {
      expect(
        checkMessage("deletePageConfirmMessage", ko, { deletePageConfirmMessage: message }),
      ).toEqual(["ko.deletePageConfirmMessage / en.deletePageConfirmMessage placeholder mismatch"]);
    }
  });
});
