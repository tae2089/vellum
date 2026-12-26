import { describe, expect, it } from "vitest";
import { enMessages, koMessages, type VellumUiMessages } from "../src/i18n.js";

const PROTECTION_KEYS = [
  "signedSaveConfirm",
  "savePdf",
  "reconnectEditsLost",
  "workspaceSaveFailed",
  "workspaceAnnotationsFailed",
  "workspaceRestoreIncomplete",
  "workspaceSourceFailed",
  "signatureWeakKey",
  "signatureRevocationNotChecked",
  "signatureRevocationUnknown",
  "unsavedRedactionsWarning",
  "hiddenLayersNotice",
  "applyRedactions",
  "bulkRedactionConfirmTitle",
  "redactAllMatches",
  "noMatchesRedacted",
  "deletePageConfirmTitle",
  "deletePage",
  "bulkReviewConfirmTitle",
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
  it.each(PROTECTION_KEYS)("checks ko/en presence and placeholders for %s", (key) => {
    expect(checkMessage(key, koMessages.ui, enMessages.ui)).toEqual([]);
  });

  it("explains that saving retains hidden content without inserting layer or document data (#1118)", () => {
    const ko = koMessages.ui.hiddenLayersNotice;
    const en = enMessages.ui.hiddenLayersNotice;
    expect(ko).toContain("저장해도 숨긴 내용은 PDF에서 삭제되지 않습니다");
    expect(en).toContain("Saving the PDF does not remove the hidden content");
    expect(placeholders(ko)).toBe("");
    expect(placeholders(en)).toBe("");
  });

  it("identifies missing and whitespace-only entries by locale and key", () => {
    expect(checkMessage("cancel", {}, { cancel: " \t\n" })).toEqual([
      "ko.cancel missing or blank",
      "en.cancel missing or blank",
    ]);
  });

  it("allows reordering placeholders across languages", () => {
    const ko = { bulkRedactionConfirmTitle: "{pages}쪽에서 {count}건 삭제" };
    const en = { bulkRedactionConfirmTitle: "Redact {count} matches on {pages} pages" };
    expect(checkMessage("bulkRedactionConfirmTitle", ko, en)).toEqual([]);
  });

  it("flags removed, renamed and repeated placeholders without logging message content", () => {
    const ko = { deletePageConfirmTitle: "{page}쪽 삭제" };
    for (const title of ["Delete page", "Delete page {index}", "Delete page {page} ({page})"]) {
      expect(checkMessage("deletePageConfirmTitle", ko, { deletePageConfirmTitle: title })).toEqual(
        ["ko.deletePageConfirmTitle / en.deletePageConfirmTitle placeholder mismatch"],
      );
    }
  });
});
