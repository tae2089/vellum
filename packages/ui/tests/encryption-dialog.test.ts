import { describe, expect, it } from "vitest";
import { VellumEncryptionDialogElement } from "../src/components/encryption-dialog.js";

describe("VellumEncryptionDialogElement", () => {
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
