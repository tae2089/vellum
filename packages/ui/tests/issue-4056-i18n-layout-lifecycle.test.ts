import { enMessages, koMessages } from "@vellum-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatReviewActionError,
  formatUnsupportedReviewReason,
  isReviewKorean,
} from "../src/components/annotation-review-actions.js";
import { triggerAttachmentDownload } from "../src/components/attachment-panel.js";
import { renderPermissionBadge } from "../src/components/permission-status.js";
import { renderSheetTabs } from "../src/components/sheet-tabs.js";
import { getFailureCopy } from "../src/components/signature-status-meta.js";
import { followKeyboard, unfollowKeyboard } from "../src/controllers/keyboard-inset.js";
import { isWorksheetComment } from "../src/controllers/worksheet-comment.js";
import { narrow } from "../src/controllers/workspace-layout.js";
import { WorkspaceState } from "../src/controllers/workspace-state.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("#4056 UI i18n, layout, lifecycle, and structured metadata", () => {
  it("reads signature failure and review action messages from @vellum-sdk/core i18n", () => {
    expect(getFailureCopy(koMessages.ui).verificationFailed).toBe("서명 확인 실패");
    expect(getFailureCopy(enMessages.ui).verificationFailed).toBe("Signature Verification Failed");
    expect(
      getFailureCopy({ ...enMessages.ui, sigVerificationFailed: "Custom" }).verificationFailed,
    ).toBe("Custom");
    expect(isReviewKorean(undefined, koMessages.ui)).toBe(true);
    expect(isReviewKorean(undefined, enMessages.ui)).toBe(false);
    expect(formatUnsupportedReviewReason(undefined, koMessages.ui)).toContain("지원하지 않습니다");
    expect(formatReviewActionError("reply", undefined, enMessages.ui)).toContain("draft");
  });

  it("uses structured annotation.source and explicit spreadsheet MIME metadata", () => {
    expect(
      isWorksheetComment(
        {
          id: "custom-id",
          pageIndex: 0,
          rect: { x: 0, y: 0, width: 0.1, height: 0.1 },
          color: { r: 255, g: 0, b: 0, a: 255 },
          author: null,
          createdAt: null,
          source: "xlsx-comment",
          kind: { type: "note", contents: "hi" },
        },
        "application/octet-stream",
      ),
    ).toBe(true);

    const tabs = renderSheetTabs(
      {
        loaded: true,
        loading: false,
        loadProgress: null,
        error: null,
        errorCode: null,
        currentPage: 1,
        zoom: 1,
        rotation: 0,
        crossOriginIsolated: false,
        document: {
          title: "book.xls",
          mimeType: "application/vnd.ms-excel",
          pageCount: 2,
          pages: [
            { pageIndex: 0, width: 600, height: 800, rotation: 0 },
            { pageIndex: 1, width: 600, height: 800, rotation: 0 },
          ],
          outline: [
            { title: "S1", pageIndex: 0, children: [] },
            { title: "S2", pageIndex: 1, children: [] },
          ],
        },
      },
      enMessages.ui,
      vi.fn(),
    );
    expect(tabs).toBeTruthy();
  });

  it("uses File MIME type before extension in WorkspaceState.updateFileTitle", () => {
    const ws = new WorkspaceState();
    const doc = new File(["x"], "report.bin", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    expect(ws.updateFileTitle(doc)).toBe(true);
    expect(ws.tabs[0]?.title).toBe("report.bin");
  });

  it("uses the MIME essence for automatic Office titles and extension fallbacks #4255", () => {
    const mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    const typed = new File(["x"], "typed.bin", { type: `${mime}; charset=utf-8` });
    const fallback = new File(["x"], "fallback.docx", {
      type: "application/octet-stream; charset=utf-8",
    });
    const typedState = new WorkspaceState();
    expect(typedState.updateFileTitle(typed)).toBe(true);
    expect(typedState.tabs[0]?.title).toBe("typed.bin");
    expect(
      typedState.updateFileTitle(typed, undefined, `  ${mime.toUpperCase()} ; charset=utf-8`),
    ).toBe(false);
    expect(typedState.tabs[0]?.title).toBe("typed.bin");

    const fallbackState = new WorkspaceState();
    expect(fallbackState.updateFileTitle(fallback)).toBe(true);
    expect(fallbackState.tabs[0]?.title).toBe("fallback.docx");
    const pdf = new File(["x"], "document.pdf", { type: "application/pdf; charset=utf-8" });
    expect(fallbackState.updateFileTitle(pdf)).toBe(true);
    expect(fallbackState.tabs[0]?.title).toBe("Document 1");

    const custom = fallbackState.addTab("My title");
    expect(fallbackState.updateFileTitle(typed, custom.id)).toBe(false);
    expect(custom.title).toBe("My title");
  });

  it("checks container width first in narrow()", () => {
    const viewer = {
      isConnected: true,
      clientWidth: 600,
      ownerDocument: { defaultView: { matchMedia: () => ({ matches: false }) } },
    } as never;
    expect(narrow(viewer)).toBe(true);
    const wide = {
      isConnected: true,
      clientWidth: 1200,
      ownerDocument: { defaultView: { matchMedia: () => ({ matches: true }) } },
    } as never;
    expect(narrow(wide)).toBe(false);
  });

  it("delays attachment blob URL revocation to 30s and revokes early on pagehide", () => {
    vi.useFakeTimers();
    const revoke = vi.fn();
    const create = vi.fn(() => "blob:test/att");
    const listeners = new Map<string, () => void>();
    vi.stubGlobal("URL", { createObjectURL: create, revokeObjectURL: revoke });
    vi.stubGlobal("window", {
      addEventListener: (ev: string, cb: () => void) => listeners.set(ev, cb),
      removeEventListener: (ev: string) => listeners.delete(ev),
    });
    vi.stubGlobal("document", {
      createElement: () => ({ style: {}, download: "", click: vi.fn() }),
      body: { appendChild: vi.fn(), removeChild: vi.fn() },
    });

    const att = {
      id: "1",
      fileName: "a.txt",
      mimeType: "text/plain",
      size: 1,
      description: "",
      compressed: false,
      data: new Uint8Array([65]),
    };
    expect(triggerAttachmentDownload(att)).toBe(true);
    vi.advanceTimersByTime(5_000);
    expect(revoke).not.toHaveBeenCalled();
    listeners.get("pagehide")?.();
    expect(revoke).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_000);
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it("prefers navigator.virtualKeyboard over visualViewport when available", () => {
    const vkListeners = new Map<string, () => void>();
    const props = new Map<string, string>();
    const field = { matches: () => true, scrollIntoView: vi.fn() };
    vi.stubGlobal("navigator", {
      virtualKeyboard: {
        boundingRect: { height: 280 },
        addEventListener: (ev: string, cb: () => void) => vkListeners.set(ev, cb),
        removeEventListener: (ev: string) => vkListeners.delete(ev),
      },
    });
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
      cb();
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const host = {
      matches: () => true,
      ownerDocument: { activeElement: field },
      shadowRoot: { activeElement: field },
      style: {
        setProperty: (k: string, v: string) => props.set(k, v),
        removeProperty: (k: string) => props.delete(k),
      },
      getBoundingClientRect: () => ({ bottom: 800 }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as never;

    followKeyboard(host);
    vkListeners.get("geometrychange")?.();
    expect(props.get("--vellum-keyboard-inset")).toBe("280px");
    unfollowKeyboard(host);
    expect(vkListeners.size).toBe(0);
  });

  it("flips permission popover above summary when near bottom edge", () => {
    vi.stubGlobal("innerWidth", 800);
    vi.stubGlobal("innerHeight", 500);
    const tpl = renderPermissionBadge(
      {
        permissions: { print: false, copy: false, modify: false, annotate: false },
        permissionAccessLevel: "user",
      },
      undefined,
      "en",
    );
    expect(tpl).toBeTruthy();
    const toggle = (tpl as { values: unknown[] }).values[0] as (e: Event) => void;
    const popoverStyle: Record<string, string> = {};
    const details = {
      open: true,
      querySelector: (sel: string) => {
        if (sel === "summary") {
          return { getBoundingClientRect: () => ({ left: 700, top: 450, bottom: 480 }) };
        }
        return {
          getBoundingClientRect: () => ({ width: 300, height: 200 }),
          style: popoverStyle,
        };
      },
    };
    toggle({ currentTarget: details } as unknown as Event);
    expect(popoverStyle.left).toBe("492px");
    expect(popoverStyle.top).toBe("248px");
  });
});
