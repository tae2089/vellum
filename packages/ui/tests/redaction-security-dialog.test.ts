import { enMessages, koMessages } from "@vellum/core";
import { describe, expect, it } from "vitest";
import { VellumEncryptionDialogElement } from "../src/components/encryption-dialog.js";

describe("redaction security dialog & pre-populated encryption dialog (#3977)", () => {
  it("provides ko and en labels for all three security-removed dialog actions", () => {
    expect(koMessages.ui.redactionSecurityRemovedTitle).toBeTruthy();
    expect(koMessages.ui.redactionSecurityRemovedMessage).toBeTruthy();
    expect(koMessages.ui.redactionSecuritySetNewPassword).toBe("새 암호 설정");
    expect(koMessages.ui.redactionSecuritySaveUnprotected).toBe("보안 없이 저장");
    expect(enMessages.ui.redactionSecurityRemovedTitle).toBeTruthy();
    expect(enMessages.ui.redactionSecurityRemovedMessage).toBeTruthy();
    expect(enMessages.ui.redactionSecuritySetNewPassword).toBe("Set new password");
    expect(enMessages.ui.redactionSecuritySaveUnprotected).toBe("Save without security");
  });

  it("pre-populates algorithm, visible checkboxes, and preserves hidden /P bits via rawPermissionFlags", () => {
    const dialog = new VellumEncryptionDialogElement();
    const rawFlags = (-4 & ~(0x0100 | 0x0400 | 0x0800)) | 0;
    dialog.applyInitialEncryption({
      algorithm: "aes-128",
      permissions: { print: true, copy: false, modify: true, annotate: false },
      permissionFlags: rawFlags & ~0x0010,
      hasRestrictions: true,
    });
    expect(dialog.algorithm).toBe("aes-128");
    expect(dialog.allowPrint).toBe(true);
    expect(dialog.allowCopy).toBe(false);
    expect(dialog.allowModify).toBe(true);
    expect(dialog.allowAnnotate).toBe(false);
    dialog.userPassword = "secret";
    const opts = dialog.getOptions();
    expect(opts.rawPermissionFlags).toBe((rawFlags & ~0x0010) | 0);
    dialog.clearPasswords();
    expect(dialog.userPassword).toBe("");
    expect(dialog.confirmUserPassword).toBe("");
    expect(dialog.ownerPassword).toBe("");
  });
});
