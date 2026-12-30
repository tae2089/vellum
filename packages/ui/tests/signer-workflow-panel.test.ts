import { SignerWorkflowController } from "@vellum-sdk/core";
import { LitElement } from "lit";
import { describe, expect, it, vi } from "vitest";
import { VellumSignerWorkflowPanelElement } from "../src/components/signer-workflow-panel.js";

describe("VellumSignerWorkflowPanelElement", () => {
  it("syncs snapshot from controller and completes active signer field", async () => {
    const controller = new SignerWorkflowController([
      { id: "s1", name: "Kim Taebin", order: 1 },
      { id: "s2", name: "Lee Jisu", order: 2 },
    ]);
    controller.assignField({
      id: "sig-1",
      signerId: "s1",
      type: "initial",
      pageIndex: 0,
      rect: { left: 0.1, top: 0.8, width: 0.2, height: 0.08 },
      required: true,
    });

    const panel = new VellumSignerWorkflowPanelElement();
    panel.controller = controller;
    expect(panel.snapshot?.activeSignerId).toBe("s1");

    const [signer] = panel.snapshot?.signers ?? [];
    const [field] = panel.snapshot?.fields ?? [];
    expect(signer).toBeDefined();
    expect(field).toBeDefined();

    if (signer && field) {
      await panel.completeField(signer, field);
    }
    expect(panel.snapshot?.completedCount).toBe(1);
    expect(panel.snapshot?.fields[0]?.value).toBe("KT");
  });

  it.each([
    ["𠮷田 太郎", "𠮷太"],
    ["E\u0301mile Durand", "E\u0301D"],
    ["Anna  Béa Charlie Delta", "ABC"],
    ["ßmith Franz Keller", "SSF"],
  ])("derives complete initials for %s (#4133)", async (name, initials) => {
    const controller = new SignerWorkflowController([{ id: "s1", name, order: 1 }]);
    controller.assignField({
      id: "initial",
      signerId: "s1",
      type: "initial",
      pageIndex: 0,
      rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
      required: true,
    });
    const panel = new VellumSignerWorkflowPanelElement();
    panel.controller = controller;
    const snapshot = controller.getSnapshot();
    const [signer] = snapshot.signers;
    const [field] = snapshot.fields;
    await panel.completeField(signer, field);
    expect(panel.snapshot?.fields[0]?.value).toBe(initials);
  });

  it("passes documentBytes to pkcs7Hook, deduplicates clicks, formats local date, surfaces errors, and resubscribes (#244, #250)", async () => {
    const controller = new SignerWorkflowController([{ id: "s1", name: "Kim", order: 1 }]);
    controller.assignField({
      id: "d1",
      signerId: "s1",
      type: "date",
      pageIndex: 0,
      rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
      required: true,
    });

    const panel = new VellumSignerWorkflowPanelElement();
    panel.controller = controller;
    const docBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    let seenPayload: Uint8Array | null = null;
    let calls = 0;
    let release!: () => void;
    panel.documentBytes = docBytes;
    panel.pkcs7Hook = async (req) => {
      calls += 1;
      seenPayload = req.payload;
      await new Promise<void>((r) => {
        release = r;
      });
      return { pkcs7Hex: "3000" };
    };

    const signer = panel.snapshot?.signers[0];
    const field = panel.snapshot?.fields[0];
    expect(signer && field).toBeTruthy();
    if (!signer || !field) return;

    const p1 = panel.completeField(signer, field);
    const p2 = panel.completeField(signer, field);
    release();
    await Promise.all([p1, p2]);
    expect(calls).toBe(1);
    expect(seenPayload).toEqual(docBytes);

    const now = new Date();
    const expectedDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    expect(panel.snapshot?.fields[0]?.value).toBe(expectedDate);

    // Error surfacing & retry without unhandled rejection
    controller.assignField({
      id: "err1",
      signerId: "s1",
      type: "signature",
      pageIndex: 0,
      rect: { left: 0.1, top: 0.2, width: 0.2, height: 0.05 },
      required: true,
    });
    panel.pkcs7Hook = async () => {
      throw new Error("KMS unreachable");
    };
    const errField = panel.snapshot?.fields[1];
    if (errField) {
      await panel.completeField(signer, errField);
    }
    expect(panel.errorMessage).toContain("KMS unreachable");

    // Re-subscribe after disconnect/reconnect
    const superConnected = vi
      .spyOn(LitElement.prototype, "connectedCallback")
      .mockImplementation(() => {});
    try {
      panel.disconnectedCallback();
      panel.connectedCallback();
    } finally {
      superConnected.mockRestore();
    }
    panel.pkcs7Hook = undefined;
    if (errField) {
      await panel.completeField(signer, errField);
    }
    expect(panel.snapshot?.isComplete).toBe(true);
  });
});
