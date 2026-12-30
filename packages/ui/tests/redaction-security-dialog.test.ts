import { enMessages, koMessages } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { VellumEncryptionDialogElement } from "../src/components/encryption-dialog.js";
import {
  requestModalEncryptionOptions,
  showRedactionSecurityError,
} from "../src/components/redaction-security-dialog.js";
import { loadEncryptionDialogModule } from "../src/components/viewer-module.js";

vi.mock("../src/components/viewer-module.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/components/viewer-module.js")>();
  return { ...actual, loadEncryptionDialogModule: vi.fn() };
});

describe("redaction security dialog & pre-populated encryption dialog (#3977, #4003)", () => {
  it("provides ko and en labels for all security-removed dialog actions and load errors", () => {
    expect(koMessages.ui.redactionSecurityRemovedTitle).toBeTruthy();
    expect(koMessages.ui.redactionSecurityRemovedMessage).toBeTruthy();
    expect(koMessages.ui.redactionSecuritySetNewPassword).toBe("새 암호 설정");
    expect(koMessages.ui.redactionSecuritySaveUnprotected).toBe("보안 없이 저장");
    expect(koMessages.ui.redactionSecurityDialogLoadErrorTitle).toBeTruthy();
    expect(koMessages.ui.redactionSecurityDialogLoadError).toBeTruthy();
    expect(enMessages.ui.redactionSecurityRemovedTitle).toBeTruthy();
    expect(enMessages.ui.redactionSecurityRemovedMessage).toBeTruthy();
    expect(enMessages.ui.redactionSecuritySetNewPassword).toBe("Set new password");
    expect(enMessages.ui.redactionSecuritySaveUnprotected).toBe("Save without security");
    expect(enMessages.ui.redactionSecurityDialogLoadErrorTitle).toBeTruthy();
    expect(enMessages.ui.redactionSecurityDialogLoadError).toBeTruthy();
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

  it("passes trustedTypesPolicy to lazy loader and throws WASM_LOAD_FAILED when loading fails (#4003)", async () => {
    const root = {
      isConnected: true,
      ownerDocument: { defaultView: {}, createElement: vi.fn() },
      appendChild: vi.fn(),
    } as unknown as ShadowRoot;
    const trigger = { isConnected: true, focus: vi.fn() } as unknown as HTMLElement;
    const policy = { createScriptURL: (u: string) => u };
    const mockedLoader = vi.mocked(loadEncryptionDialogModule);
    mockedLoader.mockRejectedValueOnce(new Error("chunk failed"));
    await expect(
      requestModalEncryptionOptions(
        root,
        {
          algorithm: "aes-256",
          permissions: { print: true, copy: true, modify: false, annotate: false },
          permissionFlags: -4,
          hasRestrictions: true,
        },
        {
          messages: enMessages.ui,
          trigger,
          signal: new AbortController().signal,
          trustedTypesPolicy: policy,
        },
      ),
    ).rejects.toMatchObject({ code: "WASM_LOAD_FAILED" });
    expect(mockedLoader).toHaveBeenCalledWith(policy);
  });

  it("returns cleanly without throwing when showing error dialog on disconnected root (#4003)", async () => {
    const createElement = vi.fn();
    const root = {
      isConnected: false,
      ownerDocument: { createElement },
      appendChild: vi.fn(),
    } as unknown as ShadowRoot;
    const trigger = { isConnected: false, focus: vi.fn() } as unknown as HTMLElement;
    await showRedactionSecurityError(root, {
      messages: koMessages.ui,
      trigger,
      signal: new AbortController().signal,
    });
    expect(createElement).not.toHaveBeenCalled();
  });
});
