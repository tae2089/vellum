import { enMessages, koMessages } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import { VellumEncryptionDialogElement } from "../src/components/encryption-dialog.js";

describe("VellumEncryptionDialogElement", () => {
  it.each(["passwordTooShortError", "passwordMismatchError"] as const)(
    "updates a visible %s when the dialog locale or host messages change",
    (key) => {
      const el = new VellumEncryptionDialogElement();
      if (key === "passwordMismatchError") el.userPassword = "test-user";
      (el as unknown as { handleSubmit(event: Event): void }).handleSubmit(new Event("submit"));
      expect(el.validationError).toBe(enMessages.ui[key]);
      el.locale = "ko";
      expect(el.validationError).toBe(koMessages.ui[key]);
      el.messages = enMessages.ui;
      expect(el.validationError).toBe(enMessages.ui[key]);
      el.clearPasswords();
      expect(el.validationError).toBe("");
    },
  );

  it("keeps a caller-provided validation message across locale changes", () => {
    const el = new VellumEncryptionDialogElement();
    el.validationError = "Custom validation";
    el.locale = "ko";
    expect(el.validationError).toBe("Custom validation");
  });

  it("builds PdfEncryptionOptions from component properties", () => {
    const el = new VellumEncryptionDialogElement();
    el.userPassword = "user-pw";
    el.ownerPassword = "owner-pw";
    el.allowPrint = true;
    el.allowCopy = false;
    el.allowModify = false;
    el.allowAnnotate = true;

    expect(el.getOptions()).toEqual({
      userPassword: "user-pw",
      ownerPassword: "owner-pw",
      algorithm: "aes-256",
      permissions: {
        print: true,
        copy: false,
        modify: false,
        annotate: true,
      },
    });

    el.algorithm = "aes-128";
    expect(el.getOptions().algorithm).toBe("aes-128");
  });

  it("omits ownerPassword when left empty", () => {
    const el = new VellumEncryptionDialogElement();
    el.userPassword = "only-user";
    el.ownerPassword = "";
    expect(el.getOptions().ownerPassword).toBeUndefined();
  });
});
