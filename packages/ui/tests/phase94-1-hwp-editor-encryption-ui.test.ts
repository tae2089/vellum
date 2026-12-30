import { getMessages } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import { VellumHwpEditorElement } from "../src/components/hwp-editor.js";

describe("Phase 94-1 (#1183): <vellum-hwp-editor> encryption UI & i18n", () => {
  it("provides localized ko/en strings for HWP encryption confirmation and HML notice", () => {
    const ko = getMessages("ko").ui;
    const en = getMessages("en").ui;

    expect(ko.hwpExportFormatLabel).toBeTruthy();
    expect(ko.hwpPasswordConfirmPlaceholder).toBeTruthy();
    expect(ko.hwpPasswordMismatchError).toContain("일치하지 않습니다");
    expect(ko.hwpPasswordUnsupportedHml).toContain("HML");
    expect(ko.hwpExportEncryptedNotice).toContain("암호화");
    expect(ko.hwpExportPlaintextNotice).toContain("암호화 없이");
    expect(ko.hwpExportFailedNotice).toContain("비밀번호를 지웠습니다");

    expect(en.hwpExportFormatLabel).toBeTruthy();
    expect(en.hwpPasswordConfirmPlaceholder).toBeTruthy();
    expect(en.hwpPasswordMismatchError).toContain("do not match");
    expect(en.hwpPasswordUnsupportedHml).toContain("HML");
    expect(en.hwpExportEncryptedNotice).toContain("password encryption");
    expect(en.hwpExportPlaintextNotice).toContain("without encryption");
    expect(en.hwpExportFailedNotice).toContain("cleared");
  });

  it("defaults exportFormat to hwp and exposes setExportResult / setExportError methods", () => {
    const el = new VellumHwpEditorElement();
    expect(el.exportFormat).toBe("hwp");
    expect(typeof el.setExportResult).toBe("function");
    expect(typeof el.setExportError).toBe("function");
  });
});
