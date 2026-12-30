import {
  type Annotation,
  enMessages,
  koMessages,
  SignerWorkflowController,
} from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { renderAnnotationReviewPanel } from "../src/components/annotation-review-panel.js";
import { VellumMediaViewerElement } from "../src/components/media-viewer.js";
import { VellumSignerWorkflowPanelElement } from "../src/components/signer-workflow-panel.js";
import { renderLoadErrorBanner, resolveEmptyHint } from "../src/components/viewer-notices.js";
import { formatLoadErrorNotice } from "../src/controllers/load-failure.js";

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

function makeAnnot(id: string, pageIndex: number, status: Annotation["status"]): Annotation {
  return {
    id,
    pageIndex,
    kind: { type: "rectangle", rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.1 } },
    color: "#3b82f6",
    opacity: 1,
    status,
    createdAt: "2026-12-26T00:00:00.000Z",
    updatedAt: "2026-12-26T00:00:00.000Z",
  } as unknown as Annotation;
}

describe("Phase 47-2 UI fixes", () => {
  it("#1513 binds reply drafts per annotation ID across filtering and submission", () => {
    const drafts = new Map<string, string>([
      ["a1", "1쪽에만 남길 답글"],
      ["a2", "2쪽 전용"],
    ]);
    const a1 = makeAnnot("a1", 0, "none");
    const a2 = makeAnnot("a2", 1, "accepted");
    const onDraftChange = (id: string, value: string) => {
      if (value) drafts.set(id, value);
      else drafts.delete(id);
    };
    const unfilteredText = collectMarkupText(
      renderAnnotationReviewPanel({
        annotations: [a1, a2],
        repliesByParent: new Map(),
        selectedId: null,
        filterType: "all",
        filterStatus: "all",
        filterAuthor: "",
        replyDrafts: drafts,
        onReplyDraftChange: onDraftChange,
        messages: koMessages.ui,
        onFilterTypeChange: vi.fn(),
        onFilterStatusChange: vi.fn(),
        onFilterAuthorChange: vi.fn(),
        onJumpToAnnotation: vi.fn(),
        onStatusChange: vi.fn(),
        onSubmitReply: vi.fn(),
      }),
    );
    expect(unfilteredText).toContain("data-reply-for=a1");
    expect(unfilteredText).toContain("data-reply-for=a2");

    const filteredText = collectMarkupText(
      renderAnnotationReviewPanel({
        annotations: [a2],
        repliesByParent: new Map(),
        selectedId: null,
        filterType: "all",
        filterStatus: "accepted",
        filterAuthor: "",
        replyDrafts: drafts,
        onReplyDraftChange: onDraftChange,
        messages: koMessages.ui,
        onFilterTypeChange: vi.fn(),
        onFilterStatusChange: vi.fn(),
        onFilterAuthorChange: vi.fn(),
        onJumpToAnnotation: vi.fn(),
        onStatusChange: vi.fn(),
        onSubmitReply: vi.fn(),
      }),
    );
    expect(filteredText).toContain("2쪽 전용");
    expect(filteredText).not.toContain("1쪽에만 남길 답글");
    expect(filteredText).toContain("data-reply-for=a2");
    expect(drafts.get("a1")).toBe("1쪽에만 남길 답글");
  });

  it("#1499 and #1345 format restricted empty hints and load-error alert banners", () => {
    expect(resolveEmptyHint(enMessages.ui, ".pdf,.docx", "en")).toBe(
      "Drop a PDF / DOCX file here, or click Open File.",
    );
    expect(resolveEmptyHint(koMessages.ui, ".pdf,.hwp", "ko")).toBe(
      "PDF / HWP 파일을 여기에 놓거나 파일 열기를 클릭하세요.",
    );
    const notice = formatLoadErrorNotice("ko", {
      name: "photo.xyz",
      code: "UNSUPPORTED_FORMAT",
      empty: false,
    });
    expect(notice).toContain("photo.xyz");
    expect(notice).toContain(koMessages.errors.UNSUPPORTED_FORMAT);
    const banner = collectMarkupText(
      renderLoadErrorBanner({
        viewerState: { loaded: true } as import("@vellum-sdk/core").ViewerState,
        loadErrorNotice: notice,
        messages: koMessages.ui,
        onDismissLoadError: vi.fn(),
      }),
    );
    expect(banner).toContain('role="alert"');
    expect(banner).toContain("photo.xyz");
  });

  it("#1309 marks signer active while optional field remains and exposes Skip Optional", () => {
    const ctrl = new SignerWorkflowController(
      [
        { id: "a", name: "Alice", order: 1 },
        { id: "b", name: "Bob", order: 2 },
      ],
      { sequential: true },
    );
    ctrl.assignField({
      id: "a-req",
      signerId: "a",
      type: "initial",
      pageIndex: 0,
      rect: { left: 0.1, top: 0.1, width: 0.1, height: 0.05 },
      required: true,
      signedAt: "2026-12-26T00:00:00.000Z",
    });
    ctrl.assignField({
      id: "a-opt",
      signerId: "a",
      type: "initial",
      pageIndex: 0,
      rect: { left: 0.25, top: 0.1, width: 0.1, height: 0.05 },
      required: false,
    });
    ctrl.assignField({
      id: "b-req",
      signerId: "b",
      type: "signature",
      pageIndex: 0,
      rect: { left: 0.1, top: 0.3, width: 0.2, height: 0.05 },
      required: true,
    });
    const el = new VellumSignerWorkflowPanelElement();
    el.controller = ctrl;
    const beforeHtml = collectMarkupText((el as unknown as { render(): unknown }).render());
    expect(beforeHtml).toContain("data-status=active");
    expect(beforeHtml).toContain("Skip Optional");
    expect(ctrl.getActiveSigner()?.id).toBe("a");

    ctrl.skipOptionalFields("a");
    const afterHtml = collectMarkupText((el as unknown as { render(): unknown }).render());
    expect(afterHtml).toContain("data-status=done");
    expect(ctrl.getActiveSigner()?.id).toBe("b");
  });

  it("#1308 resets clock/duration and isolates draft notes when media src changes", () => {
    const el = new VellumMediaViewerElement();
    el.src = "clip-6s.wav";
    el.currentTime = 4;
    el.duration = 6;
    el.draftNote = "first clip";

    el.src = "clip-2s.wav";
    el.willUpdate(new Map([["src", "clip-6s.wav"]]));
    expect(el.currentTime).toBe(0);
    expect(el.duration).toBe(0);
    expect(el.draftNote).toBe("");

    // Switching back restores the draft attached to the original clip.
    el.src = "clip-6s.wav";
    el.willUpdate(new Map([["src", "clip-2s.wav"]]));
    expect(el.draftNote).toBe("first clip");
  });
});
