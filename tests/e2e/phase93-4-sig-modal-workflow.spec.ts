import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { loadDemoComponents } from "./load-demo-components";
import { replaceDocument } from "./replace-document";

const FIXTURE_PDF = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");
const FIXTURE_PDF_2 = path.resolve(process.cwd(), "tests/fixtures/links-sample.pdf");
const SIG_MODAL_URL = `/@fs/${path.resolve("packages/ui/dist/components/signature-modal.js").replaceAll(path.sep, "/")}`;

/** Valid 16x16 opaque blue PNG synthesized purely for test verification (no PII). */
const SYNTHETIC_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFUlEQVR4nGP4z8BAEmIY1TCqQSQAAK9bA/+8z8eAAAAAAElFTkSuQmCC";

async function countCanvasOpaquePixels(canvas: Locator): Promise<number> {
  return canvas.evaluate((el) => {
    const c = el as HTMLCanvasElement;
    const ctx = c.getContext("2d");
    if (!ctx) return 0;
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    let opaque = 0;
    for (let i = 3; i < data.length; i += 4) {
      if ((data[i] ?? 0) > 0) opaque += 1;
    }
    return opaque;
  });
}

async function countDataUrlOpaquePixels(page: Page, dataUrl: string): Promise<number> {
  return page.evaluate(async (url) => {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("Failed to decode signature data URL"));
      img.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return 0;
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let opaque = 0;
    for (let i = 3; i < data.length; i += 4) {
      if ((data[i] ?? 0) > 0) opaque += 1;
    }
    return opaque;
  }, dataUrl);
}

test.describe("Phase 93-4: Signature modal & signer workflow E2E", () => {
  test("cancelling drawn/uploaded signatures resets cleanly across same and new docs (#1226)", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await viewer.locator("#file-picker").setInputFiles(FIXTURE_PDF);
    await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });

    await annotate(viewer);
    const sigTool = viewer.locator('button[data-tool="signature"]');
    const undoBtn = viewer.locator('button[data-action="undo"]');
    const modal = viewer.locator("vellum-signature-modal");
    const canvas = modal.locator(".signature-canvas");
    const applyBtn = modal.locator('button[data-sig-action="apply"]');
    const closeBtn = modal.locator('button[data-sig-action="close"]');
    const fileInput = modal.locator("#sig-image-picker");

    const verifyReset = async () => {
      await sigTool.click();
      await expect(canvas).toBeVisible();
      expect(await countCanvasOpaquePixels(canvas)).toBe(0);
      expect(await fileInput.inputValue()).toBe("");
      await expect(applyBtn).toBeDisabled();
    };

    const drawSyntheticStroke = async () => {
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();
      if (!box) return;
      await page.mouse.move(box.x + 60, box.y + 80);
      await page.mouse.down();
      await page.mouse.move(box.x + 200, box.y + 50, { steps: 4 });
      await page.mouse.move(box.x + 280, box.y + 95, { steps: 4 });
      await page.mouse.up();
      await expect(applyBtn).toBeEnabled();
      expect(await countCanvasOpaquePixels(canvas)).toBeGreaterThan(0);
    };

    // 1. Drawn signature cancelled via close button on same doc
    await verifyReset();
    await drawSyntheticStroke();
    await closeBtn.click();
    await expect(modal).toBeHidden();
    await expect(viewer.locator("[data-annot-id]")).toHaveCount(0);
    await expect(undoBtn).toBeDisabled();

    // 2. Drawn signature cancelled via Escape on same doc
    await verifyReset();
    await drawSyntheticStroke();
    await page.keyboard.press("Escape");
    await expect(modal).toBeHidden();
    await expect(viewer.locator("[data-annot-id]")).toHaveCount(0);
    await expect(undoBtn).toBeDisabled();

    // 3. Uploaded synthetic PNG cancelled via close button on same doc
    await verifyReset();
    await fileInput.setInputFiles({
      name: "synthetic-sig.png",
      mimeType: "image/png",
      buffer: Buffer.from(SYNTHETIC_PNG_BASE64, "base64"),
    });
    await expect(applyBtn).toBeEnabled();
    expect(await countCanvasOpaquePixels(canvas)).toBeGreaterThan(0);
    await closeBtn.click();
    await expect(modal).toBeHidden();
    await expect(viewer.locator("[data-annot-id]")).toHaveCount(0);
    await expect(undoBtn).toBeDisabled();

    // 4. Confirm one real synthetic signature first, then cancel drafts (close + Escape)
    await verifyReset();
    await drawSyntheticStroke();
    await applyBtn.click();
    await expect(modal).toBeHidden();
    const layer = viewer.locator('.page-slot[data-page="0"] .annotation-layer');
    const lBox = await layer.boundingBox();
    expect(lBox).not.toBeNull();
    if (!lBox) return;
    await page.mouse.click(lBox.x + lBox.width * 0.5, lBox.y + lBox.height * 0.5);
    await expect(viewer.locator('.annot-item[data-annot-type="signature"] img')).toBeVisible();
    await expect(undoBtn).toBeEnabled();

    await verifyReset();
    await fileInput.setInputFiles({
      name: "synthetic-draft.png",
      mimeType: "image/png",
      buffer: Buffer.from(SYNTHETIC_PNG_BASE64, "base64"),
    });
    await expect(applyBtn).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(modal).toBeHidden();
    // Prior confirmed signature remains intact and no extra annotation was added
    await expect(viewer.locator("[data-annot-id]")).toHaveCount(1);

    // 5. Open a new document and verify signature modal opens reset
    await replaceDocument(viewer, FIXTURE_PDF_2);
    await expect(viewer.locator('.page-slot[data-page="0"]')).toBeVisible({ timeout: 15_000 });
    // A newly opened document starts in view mode.
    await annotate(viewer);
    await verifyReset();
    await closeBtn.click();

    expect(pageErrors).toEqual([]);
  });

  test("single mouse click & touch tap draw visible dot and rejected uploads preserve ink (#1365, #1366)", async ({
    browser,
  }) => {
    const context = await browser.newContext({ hasTouch: true });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    try {
      await page.goto("/");
      await page.evaluate(async (url) => {
        if (!customElements.get("vellum-signature-modal")) await import(url);
        if (!customElements.get("vellum-signature-modal")) {
          throw new Error("vellum-signature-modal did not register");
        }
      }, SIG_MODAL_URL);

      // Mouse single click (#1365)
      const appliedUrls = await page.evaluate(() => {
        const urls: string[] = [];
        const modal = document.createElement("vellum-signature-modal") as HTMLElement & {
          messages: Record<string, string>;
        };
        modal.messages = {
          signature: "Signature",
          close: "Close",
          drawSignatureHint: "Draw your signature below or upload an image.",
          clearSignature: "Clear",
          uploadSignatureImage: "Upload Image",
          applySignature: "Apply Signature",
          a11yDialogEscapeHint: "Press Escape to close",
          fileTooLarge: "The file exceeds the size limit.",
        };
        modal.addEventListener("signature-apply", (e) => {
          urls.push((e as CustomEvent<{ dataUrl: string }>).detail.dataUrl);
        });
        document.body.innerHTML = "";
        document.body.appendChild(modal);
        (window as unknown as Record<string, string[]>).__sigApplied = urls;
        return urls;
      });
      expect(appliedUrls).toEqual([]);

      const modal = page.locator("vellum-signature-modal");
      const canvas = modal.locator(".signature-canvas");
      const applyBtn = modal.locator('button[data-sig-action="apply"]');
      const fileInput = modal.locator("#sig-image-picker");
      await expect(applyBtn).toBeDisabled();

      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();
      if (!box) return;

      // Single mouse click without moving
      await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.5);
      await expect(applyBtn).toBeEnabled();
      expect(await countCanvasOpaquePixels(canvas)).toBeGreaterThan(0);
      await applyBtn.click();

      const mouseDataUrl = await page.evaluate(
        () => (window as unknown as Record<string, string[]>).__sigApplied[0] ?? "",
      );
      expect(await countDataUrlOpaquePixels(page, mouseDataUrl)).toBeGreaterThan(0);

      // Clear and test single touch tap (#1365)
      await modal.locator('button[data-sig-action="clear"]').click();
      await expect(applyBtn).toBeDisabled();
      expect(await countCanvasOpaquePixels(canvas)).toBe(0);
      await page.touchscreen.tap(box.x + box.width * 0.5, box.y + box.height * 0.5);
      await expect(applyBtn).toBeEnabled();
      expect(await countCanvasOpaquePixels(canvas)).toBeGreaterThan(0);
      await applyBtn.click();

      const touchDataUrl = await page.evaluate(
        () => (window as unknown as Record<string, string[]>).__sigApplied[1] ?? "",
      );
      expect(await countDataUrlOpaquePixels(page, touchDataUrl)).toBeGreaterThan(0);

      // Rejected uploads preserve drawn signature (#1366)
      await fileInput.setInputFiles({
        name: "bad.svg",
        mimeType: "image/svg+xml",
        buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', "utf-8"),
      });
      await expect(modal.locator(".signature-error")).toContainText("Unsupported image format");
      await expect(applyBtn).toBeEnabled();
      expect(await countCanvasOpaquePixels(canvas)).toBeGreaterThan(0);

      await fileInput.setInputFiles({
        name: "corrupt.png",
        mimeType: "image/png",
        buffer: Buffer.from("not-a-valid-png", "utf-8"),
      });
      await expect(modal.locator(".signature-error")).toContainText("Unsupported image format");
      await expect(applyBtn).toBeEnabled();

      // A real PNG signature passes the format check, so this one fails while decoding.
      await fileInput.setInputFiles({
        name: "truncated.png",
        mimeType: "image/png",
        buffer: Buffer.from(SYNTHETIC_PNG_BASE64, "base64").subarray(0, 16),
      });
      await expect(modal.locator(".signature-error")).toContainText("Unable to decode");
      await expect(applyBtn).toBeEnabled();

      await fileInput.setInputFiles({
        name: "huge.png",
        mimeType: "image/png",
        buffer: Buffer.alloc(10 * 1024 * 1024 + 1, 0),
      });
      await expect(modal.locator(".signature-error")).toContainText("exceeds the size limit");
      await expect(applyBtn).toBeEnabled();

      await applyBtn.click();
      const afterRejectUrl = await page.evaluate(
        () => (window as unknown as Record<string, string[]>).__sigApplied[2] ?? "",
      );
      expect(await countDataUrlOpaquePixels(page, afterRejectUrl)).toBeGreaterThan(0);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("renders Korean signer workflow panel cleanly and isolates workflow switching (#1227, #1525)", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/");
    await loadDemoComponents(page, "vellum-signer-workflow-panel");

    const coreUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
    await page.evaluate(async (url) => {
      const mod = (await import(url)) as {
        // biome-ignore lint/style/useNamingConvention: exported constructor name
        SignerWorkflowController: new (
          signers: Array<{ id: string; name: string; order: number }>,
          options?: { sequential?: boolean },
        ) => {
          assignField(field: Record<string, unknown>): void;
          getSnapshot(): { completedCount: number };
        };
        getMessages(locale: "ko" | "en"): { ui: Record<string, string> };
      };
      const { SignerWorkflowController: WorkflowController, getMessages } = mod;

      const wfA = new WorkflowController(
        [
          { id: "a1", name: "김태빈", order: 1 },
          { id: "a2", name: "이지수", order: 2 },
        ],
        { sequential: true },
      );
      wfA.assignField({
        id: "shared-sig",
        signerId: "a1",
        type: "signature",
        pageIndex: 0,
        rect: { left: 0.1, top: 0.2, width: 0.2, height: 0.08 },
        required: true,
      });
      wfA.assignField({
        id: "shared-init",
        signerId: "a2",
        type: "initial",
        pageIndex: 1,
        rect: { left: 0.1, top: 0.4, width: 0.2, height: 0.08 },
        required: true,
      });

      const wfB = new WorkflowController([{ id: "b1", name: "박서준", order: 1 }], {
        sequential: false,
      });
      wfB.assignField({
        id: "shared-sig",
        signerId: "b1",
        type: "signature",
        pageIndex: 0,
        rect: { left: 0.1, top: 0.2, width: 0.2, height: 0.08 },
        required: true,
      });

      const panel = document.createElement("vellum-signer-workflow-panel") as HTMLElement & {
        messages: Record<string, string>;
        controller: unknown;
        documentBytes?: Uint8Array;
        pkcs7Hook?: () => Promise<{ pkcs7Hex: string }>;
      };
      panel.messages = getMessages("ko").ui;
      panel.documentBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
      panel.controller = wfA;
      document.body.innerHTML = "";
      document.body.appendChild(panel);

      const events: string[] = [];
      panel.addEventListener("vellum-signer-field-complete", (e) => {
        events.push(`complete:${(e as CustomEvent<{ id: string }>).detail.id}`);
      });
      panel.addEventListener("vellum-signer-field-error", (e) => {
        events.push(`error:${(e as CustomEvent<{ fieldId: string }>).detail.fieldId}`);
      });

      let rejectA!: (err: Error) => void;
      panel.pkcs7Hook = () =>
        new Promise((_, rej) => {
          rejectA = rej;
        });

      const win = window as unknown as Record<string, unknown>;
      win.__wf = { wfA, wfB, panel, events, failA: () => rejectA(new Error("old error")) };
    }, coreUrl);

    const panel = page.locator("vellum-signer-workflow-panel");
    const panelText = await panel.evaluate((el) => el.shadowRoot?.textContent ?? "");
    expect(panelText).toContain("서명 절차 (순차)");
    expect(panelText).toContain("0/2 완료");
    expect(panelText).toContain("서명 차례");
    expect(panelText).toContain("대기 중");
    expect(panelText).toContain("서명하기");
    expect(panelText).toContain("이니셜 입력");
    expect(panelText).toContain("1쪽");
    expect(panelText).toContain("2쪽");
    for (const en of [
      "Signing Workflow",
      "Sequential",
      "Your Turn",
      "Waiting",
      "SIGNATURE",
      "completed",
    ]) {
      expect(panelText).not.toContain(en);
    }

    // Start slow failing op on wfA, switch to wfB, then reject wfA -> wfB stays clean
    await panel
      .locator('[data-field-id="shared-sig"] button[data-action="complete-field"]')
      .click();
    await expect(
      panel.locator('[data-field-id="shared-sig"] button[data-action="complete-field"]'),
    ).toContainText("서명 중...");

    await page.evaluate(() => {
      const wf = (
        window as unknown as Record<
          string,
          {
            wfB: unknown;
            panel: { controller: unknown; pkcs7Hook?: unknown };
            failA: () => void;
          }
        >
      ).__wf;
      wf.panel.controller = wf.wfB;
      wf.panel.pkcs7Hook = undefined;
      wf.failA();
    });

    await expect(panel.locator('[data-testid="signer-progress"]')).toContainText("0/1 완료");
    await expect(panel.locator('[data-testid="signer-error"]')).toHaveCount(0);
    await expect(
      panel.locator('[data-field-id="shared-sig"] button[data-action="complete-field"]'),
    ).toBeEnabled();
    await expect(
      panel.locator('[data-field-id="shared-sig"] button[data-action="complete-field"]'),
    ).toContainText("서명하기");

    // Completing wfB works cleanly and emits only wfB's event
    await panel
      .locator('[data-field-id="shared-sig"] button[data-action="complete-field"]')
      .click();
    await expect(panel.locator('[data-testid="signer-progress"]')).toContainText("1/1 완료");
    const events = await page.evaluate(
      () => (window as unknown as Record<string, { events: string[] }>).__wf.events,
    );
    expect(events).toEqual(["complete:shared-sig"]);
    expect(pageErrors).toEqual([]);
  });
});
