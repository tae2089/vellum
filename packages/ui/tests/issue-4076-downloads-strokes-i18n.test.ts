import { getMessages } from "@vellum-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getFormCopy } from "../src/components/form-layer-options.js";
import { getMediaViewerLabels } from "../src/components/media-viewer-helpers.js";
import { getPermissionStatusCopy } from "../src/components/permission-status.js";
import { resolveEmptyHint } from "../src/components/viewer-notices.js";
import {
  BLOB_DOWNLOAD_REVOKE_DELAY_MS,
  triggerBlobDownload,
} from "../src/controllers/blob-download.js";
import {
  drawArrowAnnotation,
  drawCloudAnnotation,
  drawPolygonAnnotation,
} from "../src/controllers/print-annotation-shapes.js";
import { getPrintMessages } from "../src/controllers/print-messages.js";

describe("issue #4076: blob downloads, stroke normalization, and consolidated i18n", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("defers blob URL revocation for 30s and revokes early on pagehide", () => {
    vi.useFakeTimers();
    const revoke = vi.fn();
    const listeners = new Map<string, () => void>();
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn(() => "blob:shared/1"),
      revokeObjectURL: revoke,
    });
    vi.stubGlobal("window", {
      addEventListener: (ev: string, cb: () => void) => listeners.set(ev, cb),
      removeEventListener: (ev: string) => listeners.delete(ev),
    });
    vi.stubGlobal("document", {
      createElement: () => ({ style: {}, download: "", click: vi.fn() }),
      body: { appendChild: vi.fn(), removeChild: vi.fn() },
    });

    expect(triggerBlobDownload(new Blob(["hi"]), "hi.txt")).toBe(true);
    vi.advanceTimersByTime(BLOB_DOWNLOAD_REVOKE_DELAY_MS - 1);
    expect(revoke).not.toHaveBeenCalled();
    listeners.get("pagehide")?.();
    expect(revoke).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(BLOB_DOWNLOAD_REVOKE_DELAY_MS);
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it("normalizes arrow, polygon, and cloud print stroke widths against page width and scale", () => {
    const widths: number[] = [];
    const ctx = {
      strokeStyle: "",
      fillStyle: "",
      lineCap: "",
      lineJoin: "",
      set lineWidth(v: number) {
        widths.push(v);
      },
      get lineWidth() {
        return widths.at(-1) ?? 1;
      },
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
    } as unknown as CanvasRenderingContext2D;

    const color = { r: 0, g: 0, b: 0, a: 255 };
    drawArrowAnnotation(
      ctx,
      {
        id: "a1",
        pageIndex: 0,
        color,
        rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
        kind: { type: "arrow", start: { x: 0.1, y: 0.1 }, end: { x: 0.3, y: 0.3 }, strokeWidth: 3 },
      } as never,
      1200,
      1600,
      0,
      2,
    );
    drawPolygonAnnotation(
      ctx,
      {
        id: "p1",
        pageIndex: 0,
        color,
        rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
        kind: {
          type: "polygon",
          vertices: [
            { x: 0.1, y: 0.1 },
            { x: 0.3, y: 0.1 },
            { x: 0.2, y: 0.3 },
          ],
          strokeWidth: 3,
          closed: true,
        },
      } as never,
      1200,
      1600,
      0,
      2,
    );
    drawCloudAnnotation(
      ctx,
      {
        id: "c1",
        pageIndex: 0,
        color,
        rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
        kind: { type: "cloud", strokeWidth: 3 },
      } as never,
      1200,
      1600,
      0,
      2,
    );
    expect(widths).toEqual([6, 6, 6]);
  });

  it("sources permission, form, print, media, and empty-hint copy from core i18n bundles", () => {
    const ko = getMessages("ko").ui;
    const en = getMessages("en").ui;
    expect(getPermissionStatusCopy("ko").ownerBadge).toBe(ko.permOwnerBadge);
    expect(getFormCopy("en").textField).toBe(en.formTextField);
    expect(getPrintMessages("ko").budgetDialogTitle).toBe(ko.printBudgetDialogTitle);
    expect(getMediaViewerLabels("ko").noteSeekHint).toBe(ko.mediaNoteSeekHint);
    expect(resolveEmptyHint(ko, ".pdf", "ko")).toContain("PDF");
    expect(resolveEmptyHint(en, ".pdf", "en")).toContain("PDF");
  });
});
