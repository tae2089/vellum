import { getMessages, SignerWorkflowController } from "@vellum-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_SIGNATURE_UPLOAD_BYTES,
  VellumSignatureModalElement,
} from "../src/components/signature-modal.js";
import { VellumSignerWorkflowPanelElement } from "../src/components/signer-workflow-panel.js";

function collectMarkupText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(collectMarkupText).join("");
  if (value && typeof value === "object" && "_$litDirective$" in value && "values" in value) {
    const dir = value as { values: unknown[] };
    const [items, , tplFn] = dir.values;
    if (Array.isArray(items) && typeof tplFn === "function") {
      return items.map((item, idx) => collectMarkupText(tplFn(item, idx))).join("");
    }
    return dir.values.map(collectMarkupText).join("");
  }
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const tpl = value as { strings: TemplateStringsArray; values: unknown[] };
    let out = "";
    for (let i = 0; i < tpl.strings.length; i++) {
      out += tpl.strings[i] ?? "";
      if (i < tpl.values.length) out += collectMarkupText(tpl.values[i]);
    }
    return out;
  }
  return "";
}

function makeWorkflow(idPrefix: string, signerNames: [string, string], sequential = true) {
  const ctrl = new SignerWorkflowController(
    [
      { id: `${idPrefix}-s1`, name: signerNames[0], order: 1 },
      { id: `${idPrefix}-s2`, name: signerNames[1], order: 2 },
    ],
    { sequential },
  );
  ctrl.assignField({
    id: "sig-shared",
    signerId: `${idPrefix}-s1`,
    type: "signature",
    pageIndex: 0,
    rect: { left: 0.1, top: 0.2, width: 0.2, height: 0.08 },
    required: true,
  });
  ctrl.assignField({
    id: "init-shared",
    signerId: `${idPrefix}-s2`,
    type: "initial",
    pageIndex: 1,
    rect: { left: 0.1, top: 0.4, width: 0.15, height: 0.06 },
    required: true,
  });
  return ctrl;
}

function requireSignerField(ctrl: SignerWorkflowController, index = 0) {
  const snap = ctrl.getSnapshot();
  const signer = snap.signers[index];
  const field = snap.fields[index];
  if (!signer || !field) {
    throw new Error(`Missing signer/field at index ${index}`);
  }
  return { signer, field };
}

function makeDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("Phase 93-4: Signer workflow localization & switching (#1227, #1525)", () => {
  it("renders Korean signer workflow panel with zero leftover English UI labels (#1525)", () => {
    const ctrl = makeWorkflow("ko", ["김태빈", "이지수"], true);
    const panel = new VellumSignerWorkflowPanelElement();
    panel.messages = getMessages("ko").ui;
    panel.controller = ctrl;

    const initialHtml = collectMarkupText((panel as unknown as { render(): unknown }).render());
    expect(initialHtml).toContain("다중 서명 절차");
    expect(initialHtml).toContain("서명 절차 (순차)");
    expect(initialHtml).toContain("0/2 완료");
    expect(initialHtml).toContain("서명 차례");
    expect(initialHtml).toContain("대기 중");
    expect(initialHtml).toContain("서명");
    expect(initialHtml).toContain("이니셜");
    expect(initialHtml).toContain("서명하기");
    expect(initialHtml).toContain("이니셜 입력");
    expect(initialHtml).toContain("1쪽");
    expect(initialHtml).toContain("2쪽");

    const forbiddenEnglish = [
      "Signing Workflow",
      "Sequential",
      "Parallel",
      "completed",
      "Your Turn",
      "Waiting",
      "SIGNATURE",
      "INITIAL",
      "DATE",
      "Sign signature",
      "Sign initial",
      "Sign date",
      "Signing...",
      "Completed",
      "Signed",
      "Multi-Signer Workflow",
      "Skip Optional",
      "(p.",
    ];
    for (const phrase of forbiddenEnglish) {
      expect(initialHtml).not.toContain(phrase);
    }

    // Pending state + parallel mode + optional skip + completed state in Korean
    const parallel = new SignerWorkflowController([{ id: "p1", name: "박서준", order: 1 }], {
      sequential: false,
    });
    parallel.assignField({
      id: "d1",
      signerId: "p1",
      type: "date",
      pageIndex: 0,
      rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
      required: true,
      signedAt: "2026-12-27T00:00:00.000Z",
    });
    parallel.assignField({
      id: "o1",
      signerId: "p1",
      type: "signature",
      pageIndex: 0,
      rect: { left: 0.1, top: 0.2, width: 0.2, height: 0.05 },
      required: false,
    });
    panel.controller = parallel;
    panel.pendingFieldIds = ["o1"];
    const parallelHtml = collectMarkupText((panel as unknown as { render(): unknown }).render());
    expect(parallelHtml).toContain("서명 절차 (병렬)");
    expect(parallelHtml).toContain("1/1 완료");
    expect(parallelHtml).toContain("서명 완료");
    expect(parallelHtml).toContain("서명 중...");
    expect(parallelHtml).toContain("선택 항목 건너뛰기");
    for (const phrase of forbiddenEnglish) {
      expect(parallelHtml).not.toContain(phrase);
    }

    parallel.skipOptionalFields("p1");
    const doneHtml = collectMarkupText((panel as unknown as { render(): unknown }).render());
    expect(doneHtml).toContain("완료");
    expect(doneHtml).not.toContain("Completed");
    expect(doneHtml).not.toContain("Skip Optional");

    // Verify English bundle keeps expected strings
    panel.messages = getMessages("en").ui;
    const enHtml = collectMarkupText((panel as unknown as { render(): unknown }).render());
    expect(enHtml).toContain("Multi-Signer Workflow");
    expect(enHtml).toContain("Signing Workflow (Parallel)");
    expect(enHtml).toContain("1/1 completed");
    expect(enHtml).toContain("Completed");
    expect(enHtml).toContain("Signed");
  });

  it("isolates in-flight completion, failure, and cancellation when switching workflows (#1227)", async () => {
    const wfA = makeWorkflow("a", ["Alice", "Bob"]);
    const wfB = makeWorkflow("b", ["Carol", "Dave"]);
    const panel = new VellumSignerWorkflowPanelElement();

    const completedEvents: Array<{ fieldId: string; owner: SignerWorkflowController | null }> = [];
    const errorEvents: Array<{
      fieldId: string;
      message: string;
      owner: SignerWorkflowController | null;
    }> = [];
    panel.addEventListener("vellum-signer-field-complete", (e) => {
      const detail = (e as CustomEvent<{ id: string }>).detail;
      completedEvents.push({ fieldId: detail.id, owner: panel.controller });
    });
    panel.addEventListener("vellum-signer-field-error", (e) => {
      const detail = (e as CustomEvent<{ fieldId: string; message: string }>).detail;
      errorEvents.push({
        fieldId: detail.fieldId,
        message: detail.message,
        owner: panel.controller,
      });
    });

    // 1. In-flight completion on A resolves after switching to B (shared field ID "sig-shared")
    const hookA = makeDeferred();
    panel.documentBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    panel.controller = wfA;
    panel.pkcs7Hook = async () => {
      await hookA.promise;
      return { pkcs7Hex: "3000" };
    };
    const firstA = requireSignerField(wfA, 0);
    const pendingA = panel.completeField(firstA.signer, firstA.field);
    expect(panel.pendingFieldIds).toEqual(["sig-shared"]);

    // Switch to B while A is still pending
    panel.controller = wfB;
    panel.pkcs7Hook = undefined;
    expect(panel.pendingFieldIds).toEqual([]);
    expect(panel.errorMessage).toBeNull();
    expect(panel.snapshot?.completedCount).toBe(0);

    // Start a separate pending op on B using the same field ID, then resolve A
    const hookB = makeDeferred();
    panel.pkcs7Hook = async () => {
      await hookB.promise;
      return { pkcs7Hex: "30020500" };
    };
    const firstB = requireSignerField(wfB, 0);
    const pendingB = panel.completeField(firstB.signer, firstB.field);
    expect(panel.pendingFieldIds).toEqual(["sig-shared"]);

    hookA.resolve();
    await pendingA;

    // A's completion must NOT clear B's pending button, change B's progress, or emit stale event
    expect(panel.pendingFieldIds).toEqual(["sig-shared"]);
    expect(panel.snapshot?.completedCount).toBe(0);
    expect(completedEvents).toEqual([]);

    hookB.resolve();
    await pendingB;
    expect(panel.pendingFieldIds).toEqual([]);
    expect(panel.snapshot?.completedCount).toBe(1);
    expect(completedEvents).toEqual([{ fieldId: "sig-shared", owner: wfB }]);

    // 2. In-flight failure on B rejects after switching to fresh workflow C (never leaks error)
    const wfC = makeWorkflow("c", ["Eve", "Frank"]);
    const failB = makeDeferred();
    panel.pkcs7Hook = async () => {
      await failB.promise;
      return { pkcs7Hex: "30020500" };
    };
    const secondB = requireSignerField(wfB, 1);
    const failingB = panel.completeField(secondB.signer, secondB.field);
    panel.controller = wfC;
    failB.reject(new Error("Workflow B KMS failure"));
    await failingB;

    expect(panel.errorMessage).toBeNull();
    expect(panel.snapshot?.completedCount).toBe(0);
    expect(errorEvents).toEqual([]);

    // 3. Switching away while getDocumentBytes is pending cancels before signing either controller
    const bytesC = makeDeferred<Uint8Array>();
    const hookSpy = vi.fn(async () => ({ pkcs7Hex: "3002" }));
    panel.pkcs7Hook = hookSpy;
    panel.getDocumentBytes = () => bytesC.promise;
    const firstC = requireSignerField(wfC, 0);
    const cancelledC = panel.completeField(firstC.signer, firstC.field);
    panel.controller = wfA;
    bytesC.resolve(new Uint8Array([1, 2, 3]));
    await cancelledC;
    expect(hookSpy).not.toHaveBeenCalled();
    expect(wfC.getSnapshot().completedCount).toBe(0);

    // 4. Reattaching wfA reflects its authoritative completed snapshot and accepts next field
    panel.getDocumentBytes = undefined;
    panel.pkcs7Hook = undefined;
    expect(panel.snapshot?.completedCount).toBe(1);
    const secondA = requireSignerField(wfA, 1);
    await panel.completeField(secondA.signer, secondA.field);
    expect(panel.snapshot?.isComplete).toBe(true);
    expect(completedEvents[completedEvents.length - 1]).toEqual({
      fieldId: "init-shared",
      owner: wfA,
    });

    // Clearing controller shows empty panel state
    panel.controller = null;
    expect(panel.snapshot).toBeNull();
    expect(panel.errorMessage).toBeNull();
    expect(panel.pendingFieldIds).toEqual([]);
  });
});

describe("Phase 93-4: Signature modal dot, rejected uploads, and reset (#1226, #1365, #1366)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function setupMockModal(opaquePixel = true) {
    const modal = new VellumSignatureModalElement();
    modal.messages = getMessages("en").ui;
    const ops: string[] = [];
    let alpha = opaquePixel ? 255 : 0;
    const ctx = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      beginPath: vi.fn(() => ops.push("beginPath")),
      arc: vi.fn(() => ops.push("arc")),
      fill: vi.fn(() => ops.push("fill")),
      moveTo: vi.fn(() => ops.push("moveTo")),
      lineTo: vi.fn(() => ops.push("lineTo")),
      stroke: vi.fn(() => ops.push("stroke")),
      clearRect: vi.fn(() => {
        ops.push("clearRect");
        alpha = 0;
      }),
      drawImage: vi.fn(() => ops.push("drawImage")),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([0, 0, 0, alpha]) })),
    };
    const picker = { value: "fake.png" };
    const canvas = {
      width: 420,
      height: 160,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 420, height: 160 }),
      getContext: () => ctx,
      setPointerCapture: vi.fn(),
      hasPointerCapture: () => false,
      releasePointerCapture: vi.fn(),
      toDataURL: () => "data:image/png;base64,SYNTHETIC",
    };
    Object.defineProperty(modal, "renderRoot", {
      value: {
        querySelector: (selector: string) => {
          if (selector === ".signature-canvas") return canvas;
          if (selector === "#sig-image-picker") return picker;
          return null;
        },
      },
    });
    return {
      modal,
      ctx,
      ops,
      picker,
      setAlpha: (next: number) => {
        alpha = next;
      },
    };
  }

  it("paints a dot on pointerdown and blocks Apply when canvas has zero opaque pixels (#1365)", () => {
    const { modal, ops, ctx } = setupMockModal(true);
    const internals = modal as unknown as {
      hasInk: boolean;
      handlePointerDown(e: PointerEvent): void;
      handleApply(): void;
      handleClose(): void;
    };
    const applied: string[] = [];
    modal.addEventListener("signature-apply", (e) => {
      applied.push((e as CustomEvent<{ dataUrl: string }>).detail.dataUrl);
    });

    // Right-click mouse event must not draw
    internals.handlePointerDown({
      pointerType: "mouse",
      button: 2,
      pointerId: 1,
      clientX: 40,
      clientY: 40,
    } as PointerEvent);
    expect(ops).toEqual([]);
    expect(internals.hasInk).toBe(false);

    // Primary mouse single click draws dot and enables Apply
    internals.handlePointerDown({
      pointerType: "mouse",
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: 80,
    } as PointerEvent);
    expect(ctx.arc).toHaveBeenCalledTimes(1);
    expect(ctx.fill).toHaveBeenCalledTimes(1);
    expect(internals.hasInk).toBe(true);
    internals.handleApply();
    expect(applied).toEqual(["data:image/png;base64,SYNTHETIC"]);

    // Transparent canvas refuses Apply even if handleApply is called directly
    const empty = setupMockModal(false);
    const emptyInternals = empty.modal as unknown as {
      hasInk: boolean;
      handlePointerDown(e: PointerEvent): void;
      handleApply(): void;
    };
    const emptyApplied: string[] = [];
    empty.modal.addEventListener("signature-apply", (e) => {
      emptyApplied.push((e as CustomEvent<{ dataUrl: string }>).detail.dataUrl);
    });
    emptyInternals.handlePointerDown({
      pointerType: "touch",
      button: 0,
      pointerId: 2,
      clientX: 120,
      clientY: 60,
    } as PointerEvent);
    expect(emptyInternals.hasInk).toBe(false);
    emptyInternals.handleApply();
    expect(emptyApplied).toEqual([]);
  });

  it("keeps drawn signature appliable after SVG, oversized, unreadable, and corrupt uploads (#1366)", () => {
    const { modal, picker } = setupMockModal(true);
    const internals = modal as unknown as {
      hasInk: boolean;
      uploadError: string;
      handlePointerDown(e: PointerEvent): void;
      handleUploadFile(e: Event): void;
      handleApply(): void;
      handleClose(): void;
    };
    internals.handlePointerDown({
      pointerType: "mouse",
      button: 0,
      pointerId: 1,
      clientX: 80,
      clientY: 70,
    } as PointerEvent);
    expect(internals.hasInk).toBe(true);

    // 1. Unsupported SVG
    const svgInput = {
      files: [{ name: "bad.svg", type: "image/svg+xml", size: 128 }],
      value: "bad.svg",
    };
    internals.handleUploadFile({ target: svgInput } as unknown as Event);
    expect(internals.hasInk).toBe(true);
    expect(internals.uploadError).toContain("Unsupported image format");
    expect(svgInput.value).toBe("");

    // 2. Oversized file
    const bigInput = {
      files: [{ name: "huge.png", type: "image/png", size: MAX_SIGNATURE_UPLOAD_BYTES + 1 }],
      value: "huge.png",
    };
    internals.handleUploadFile({ target: bigInput } as unknown as Event);
    expect(internals.hasInk).toBe(true);
    expect(internals.uploadError).toBe(getMessages("en").ui.fileTooLarge);

    // 3. FileReader error
    class FailingReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        this.onerror?.();
      }
    }
    vi.stubGlobal("FileReader", FailingReader);
    internals.handleUploadFile({
      target: { files: [{ name: "unreadable.png", type: "image/png", size: 100 }], value: "u.png" },
    } as unknown as Event);
    expect(internals.hasInk).toBe(true);
    expect(internals.uploadError).toContain("Failed to read");

    // 4. Image decode error
    class DataReader {
      result = "data:image/png;base64,CORRUPT";
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        this.onload?.();
      }
    }
    class BrokenImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        this.onerror?.();
      }
    }
    vi.stubGlobal("FileReader", DataReader);
    vi.stubGlobal("Image", BrokenImage);
    internals.handleUploadFile({
      target: { files: [{ name: "corrupt.png", type: "image/png", size: 100 }], value: "c.png" },
    } as unknown as Event);
    expect(internals.hasInk).toBe(true);
    expect(internals.uploadError).toContain("Unable to decode");

    // Drawn signature is still appliable
    const applied: string[] = [];
    modal.addEventListener("signature-apply", (e) => {
      applied.push((e as CustomEvent<{ dataUrl: string }>).detail.dataUrl);
    });
    internals.handleApply();
    expect(applied).toEqual(["data:image/png;base64,SYNTHETIC"]);

    // Close resets draft completely (#1226)
    internals.handleClose();
    expect(internals.hasInk).toBe(false);
    expect(internals.uploadError).toBe("");
    expect(picker.value).toBe("");
  });
});
