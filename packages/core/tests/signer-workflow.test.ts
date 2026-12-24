import { describe, expect, it, vi } from "vitest";
import { SignerWorkflowController } from "../src/index.js";

describe("SignerWorkflowController", () => {
  it("enforces sequential multi-signer order and advances automatically", async () => {
    const controller = new SignerWorkflowController([
      { id: "s2", name: "Bob", order: 2 },
      { id: "s1", name: "Alice", order: 1 },
    ]);

    controller.assignField({
      id: "f1",
      signerId: "s1",
      type: "signature",
      pageIndex: 0,
      rect: { left: 0.1, top: 0.7, width: 0.25, height: 0.08 },
      required: true,
    });
    controller.assignField({
      id: "f2",
      signerId: "s1",
      type: "date",
      pageIndex: 0,
      rect: { left: 0.4, top: 0.7, width: 0.15, height: 0.05 },
      required: true,
    });
    controller.assignField({
      id: "f3",
      signerId: "s2",
      type: "initial",
      pageIndex: 0,
      rect: { left: 0.6, top: 0.7, width: 0.12, height: 0.06 },
      required: true,
    });

    expect(controller.getActiveSigner()?.id).toBe("s1");
    expect(controller.canSignerAct("s1")).toBe(true);
    expect(controller.canSignerAct("s2")).toBe(false);

    await expect(controller.completeField("f3", "B")).rejects.toThrow(/waiting for earlier signer/);

    const pkcs7Hook = vi.fn(async () => ({
      pkcs7Hex: "3082010a",
      certificateCn: "Alice Corp",
      algorithm: "SHA256withRSA",
    }));

    const signed1 = await controller.completeField("f1", "Alice", {
      pkcs7Hook,
      documentBytes: new TextEncoder().encode("%PDF-1.7 test"),
    });
    expect(signed1.pkcs7Hex).toBe("3082010a");
    expect(pkcs7Hook).toHaveBeenCalledTimes(1);
    expect(controller.getActiveSigner()?.id).toBe("s1");

    await controller.completeField("f2", "2026-12-25");
    expect(controller.getActiveSigner()?.id).toBe("s2");
    expect(controller.canSignerAct("s2")).toBe(true);

    await controller.completeField("f3", "B");
    const snap = controller.getSnapshot();
    expect(snap.isComplete).toBe(true);
    expect(snap.completedCount).toBe(3);
    expect(snap.activeSignerId).toBeNull();
  });

  it("allows parallel signing when sequential is false", async () => {
    const controller = new SignerWorkflowController(
      [
        { id: "s1", name: "Alice", order: 1 },
        { id: "s2", name: "Bob", order: 2 },
      ],
      { sequential: false },
    );
    controller.assignField({
      id: "f2",
      signerId: "s2",
      type: "signature",
      pageIndex: 0,
      rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.1 },
      required: true,
    });

    expect(controller.canSignerAct("s2")).toBe(true);
    const completed = await controller.completeField("f2", "Bob");
    expect(completed.value).toBe("Bob");
  });

  it("handles optional-only sequential workflow via sign or skip (#234)", async () => {
    const controller = new SignerWorkflowController([{ id: "s1", name: "Alice", order: 1 }]);
    controller.assignField({
      id: "opt1",
      signerId: "s1",
      type: "initial",
      pageIndex: 0,
      rect: { left: 0.1, top: 0.1, width: 0.1, height: 0.05 },
      required: false,
    });
    expect(controller.getActiveSigner()?.id).toBe("s1");
    expect(controller.canSignerAct("s1")).toBe(true);
    expect(controller.getSnapshot().isComplete).toBe(false);

    controller.skipOptionalFields("s1");
    expect(controller.getSnapshot().isComplete).toBe(true);
    expect(controller.getActiveSigner()).toBeNull();
  });

  it("rejects async completion when field is removed or replaced mid-signing (#235)", async () => {
    const controller = new SignerWorkflowController([{ id: "s1", name: "Alice", order: 1 }]);
    controller.assignField({
      id: "f1",
      signerId: "s1",
      type: "signature",
      pageIndex: 0,
      rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.1 },
      required: true,
    });

    let resolveHook: (() => void) | undefined;
    const hook = vi.fn(
      () =>
        new Promise<{ pkcs7Hex: string }>((resolve) => {
          resolveHook = () => resolve({ pkcs7Hex: "3000" });
        }),
    );
    const pending = controller.completeField("f1", "Alice", {
      pkcs7Hook: hook,
      documentBytes: new Uint8Array([1, 2, 3]),
    });
    controller.removeField("f1");
    resolveHook?.();
    await expect(pending).rejects.toThrow(/removed or replaced/i);
    expect(controller.getSnapshot().fields).toHaveLength(0);
  });

  it("requires real documentBytes when pkcs7Hook is supplied (#244)", async () => {
    const controller = new SignerWorkflowController([{ id: "s1", name: "Alice", order: 1 }]);
    controller.assignField({
      id: "f1",
      signerId: "s1",
      type: "signature",
      pageIndex: 0,
      rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.1 },
      required: true,
    });
    const hook = vi.fn(async () => ({ pkcs7Hex: "3000" }));
    await expect(controller.completeField("f1", "Alice", { pkcs7Hook: hook })).rejects.toThrow(
      /document bytes are required/i,
    );
    expect(hook).not.toHaveBeenCalled();
  });
});
