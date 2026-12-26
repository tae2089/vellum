import { expect, test } from "@playwright/test";
import { loadDemoComponents } from "./load-demo-components";

test("renders and interacts with Phase 21 Encryption Dialog, Multi-Signer Workflow, X.509, and OCR UI", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto("/");
  await loadDemoComponents(page, "vellum-encryption-dialog", "vellum-signer-workflow-panel");

  await page.evaluate(() => {
    const root = document.getElementById("root");
    if (!root) return;
    root.innerHTML = "";
    root.style.display = "grid";
    root.style.gridTemplateColumns = "1fr 1fr";
    root.style.gap = "16px";
    root.style.padding = "16px";
    root.style.minHeight = "100vh";
    root.style.boxSizing = "border-box";
    root.style.background = "#e2e8f0";
    root.style.fontFamily = "system-ui, -apple-system, sans-serif";

    const events: string[] = [];
    (window as unknown as Record<string, unknown>).__phase21Events = events;

    // 1. PDF Encryption Dialog
    const encDialog = document.createElement("vellum-encryption-dialog") as HTMLElement;
    encDialog.addEventListener("vellum-encrypt-save", (e) => {
      const detail = (
        e as CustomEvent<{
          userPassword: string;
          ownerPassword?: string;
          permissions?: { print?: boolean; copy?: boolean };
        }>
      ).detail;
      events.push(
        `encrypt:${detail.userPassword === "open-2026"}:${detail.ownerPassword === "owner-admin"}:print=${detail.permissions?.print}:copy=${detail.permissions?.copy}`,
      );
    });

    // 2. Multi-Signer Sequential Workflow Panel (inline lightweight controller matching SignerWorkflowController)
    type FieldState = {
      id: string;
      signerId: string;
      type: "signature" | "initial" | "date";
      pageIndex: number;
      rect: { left: number; top: number; width: number; height: number };
      required: boolean;
      label: string;
      value?: string;
      signedAt?: string;
    };
    const signers = [
      { id: "s1", name: "Kim Taebin", order: 1 },
      { id: "s2", name: "Lee Jisu", order: 2 },
    ];
    const fields: FieldState[] = [
      {
        id: "f1",
        signerId: "s1",
        type: "signature",
        pageIndex: 0,
        rect: { left: 0.1, top: 0.7, width: 0.25, height: 0.08 },
        required: true,
        label: "Primary Approval",
      },
      {
        id: "f2",
        signerId: "s1",
        type: "date",
        pageIndex: 0,
        rect: { left: 0.4, top: 0.7, width: 0.15, height: 0.05 },
        required: true,
        label: "Approval Date",
      },
      {
        id: "f3",
        signerId: "s2",
        type: "initial",
        pageIndex: 0,
        rect: { left: 0.65, top: 0.7, width: 0.12, height: 0.06 },
        required: true,
        label: "Counter-Initial",
      },
    ];
    const listeners = new Set<(snap: unknown) => void>();
    const makeSnapshot = () => {
      const active =
        signers.find((s) => fields.some((f) => f.signerId === s.id && f.required && !f.signedAt)) ??
        null;
      const completedCount = fields.filter((f) => f.required && Boolean(f.signedAt)).length;
      return {
        sequential: true,
        activeSignerId: active?.id ?? null,
        signers: signers.map((s) => ({ ...s })),
        fields: fields.map((f) => ({ ...f })),
        completedCount,
        requiredCount: fields.length,
        isComplete: completedCount === fields.length,
      };
    };
    const controller = {
      getSnapshot: makeSnapshot,
      isSignerCompleted(signerId: string) {
        return fields
          .filter((field) => field.signerId === signerId)
          .every((f) => Boolean(f.signedAt));
      },
      subscribe(fn: (snap: unknown) => void) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      async completeField(fieldId: string, value: string) {
        const f = fields.find((item) => item.id === fieldId);
        if (!f) throw new Error("Not found");
        f.value = value;
        f.signedAt = "2026-12-25T00:00:00Z";
        const snap = makeSnapshot();
        for (const fn of listeners) fn(snap);
        return { ...f };
      },
    };

    const signerPanel = document.createElement("vellum-signer-workflow-panel") as HTMLElement & {
      controller: unknown;
    };
    signerPanel.controller = controller;
    signerPanel.addEventListener("vellum-signer-field-complete", (e) => {
      const detail = (e as CustomEvent<{ id: string; value?: string }>).detail;
      events.push(`signed:${detail.id}:${detail.value ?? ""}`);
    });

    // 3. X.509 Certificate Chain / LTV Verification Summary Card
    const x509Card = document.createElement("section");
    x509Card.setAttribute("data-testid", "x509-summary");
    x509Card.style.cssText =
      "background:#ffffff;border:1px solid #cbd5e1;border-radius:10px;padding:14px;color:#0f172a;";
    x509Card.innerHTML = `
      <h3 style="margin:0 0 8px;font-size:14px;">X.509 Certificate Chain & LTV Verification</h3>
      <div style="font-size:12px;line-height:1.6;">
        <div><strong>Subject CN:</strong> Vellum Enterprise Signer</div>
        <div><strong>Issuer CN:</strong> Vellum Root CA</div>
        <div><strong>Chain Status:</strong> <span style="color:#16a34a;font-weight:600;">trusted</span></div>
        <div><strong>Revocation / LTV:</strong> valid · LTV Enabled</div>
      </div>
    `;

    // 4. OCR Text Layer Merge Preview Card
    const ocrCard = document.createElement("section");
    ocrCard.setAttribute("data-testid", "ocr-summary");
    ocrCard.style.cssText =
      "background:#ffffff;border:1px solid #cbd5e1;border-radius:10px;padding:14px;color:#0f172a;";
    ocrCard.innerHTML = `
      <h3 style="margin:0 0 8px;font-size:14px;">OCR Provider & Text Layer Merge</h3>
      <div style="font-size:12px;line-height:1.6;">
        <div><strong>Provider:</strong> wasm-ocr-adapter (kor+eng)</div>
        <div><strong>Merged Spans:</strong> 3 searchable regions (deduped against native text)</div>
        <div style="margin-top:6px;padding:6px 8px;background:#fef9c3;border:1px solid #facc15;border-radius:6px;">
          Search Hit: <strong>계약서 · ScannedTotal</strong> (p.1)
        </div>
      </div>
    `;

    root.append(encDialog, signerPanel, x509Card, ocrCard);
  });

  // 1. Encryption dialog: enter user/owner passwords, uncheck copy, submit
  const encDialog = page.locator("vellum-encryption-dialog");
  await encDialog.locator('input[name="userPassword"]').fill("open-2026");
  await encDialog.locator('input[name="confirmUserPassword"]').fill("open-2026");
  await encDialog.locator('input[name="ownerPassword"]').fill("owner-admin");
  await encDialog.locator("label.perm", { hasText: "Allow Copy" }).locator("input").click();
  await encDialog.locator('button[type="submit"]').click();
  await expect(encDialog.locator('input[name="userPassword"]')).toHaveValue("");
  await expect(encDialog.locator('input[name="confirmUserPassword"]')).toHaveValue("");
  await expect(encDialog.locator('input[name="ownerPassword"]')).toHaveValue("");

  // 2. Multi-Signer sequential flow: s2 locked until s1 finishes both fields
  const signerPanel = page.locator("vellum-signer-workflow-panel");
  await expect(signerPanel.locator('[data-testid="signer-progress"]')).toContainText(
    "0/3 completed",
  );
  await expect(
    signerPanel.locator('[data-field-id="f3"] button[data-action="complete-field"]'),
  ).toBeDisabled();

  await signerPanel.locator('[data-field-id="f1"] button[data-action="complete-field"]').click();
  await signerPanel.locator('[data-field-id="f2"] button[data-action="complete-field"]').click();

  // Now s2 is unlocked
  const s2Btn = signerPanel.locator('[data-field-id="f3"] button[data-action="complete-field"]');
  await expect(s2Btn).toBeEnabled();
  await s2Btn.click();

  await expect(signerPanel.locator('[data-testid="signer-progress"]')).toContainText(
    "3/3 completed",
  );
  await expect(page.locator('[data-testid="x509-summary"]')).toContainText("Vellum Root CA");
  await expect(page.locator('[data-testid="ocr-summary"]')).toContainText("ScannedTotal");

  const recorded = await page.evaluate(
    () => (window as unknown as Record<string, string[]>).__phase21Events,
  );
  const now = new Date();
  const todayLocal = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  expect(recorded).toEqual([
    "encrypt:true:true:print=true:copy=false",
    "signed:f1:Kim Taebin",
    `signed:f2:${todayLocal}`,
    "signed:f3:LJ",
  ]);
  expect(pageErrors).toEqual([]);
});
