import { SignerWorkflowController } from "@vellum/core";
import { describe, expect, it } from "vitest";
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
});
