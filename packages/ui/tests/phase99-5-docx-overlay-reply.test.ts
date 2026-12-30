import { type Annotation, getMessages } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import {
  createReviewMutationHandlers,
  handleReviewReplySubmit,
  handleReviewStatusChange,
} from "../src/components/annotation-review-actions.js";
import {
  buildShellReviewPanelProps,
  renderAnnotationReviewPanel,
} from "../src/components/annotation-review-panel.js";
import { VellumDocxEditorOverlayElement } from "../src/components/docx-editor-overlay.js";
import { AnnotationController } from "../src/controllers/annotation-controller.js";

function collectMarkup(value: unknown): string {
  if (value === null || value === undefined || value === false) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) return value.map(collectMarkup).join("");
  if (typeof value === "object" && "_$litDirective$" in value && "values" in value) {
    const dir = value as { values: unknown[] };
    const [items, , tplFn] = dir.values;
    if (Array.isArray(items) && typeof tplFn === "function") {
      return items.map((item, idx) => collectMarkup(tplFn(item, idx))).join("");
    }
    return dir.values.map(collectMarkup).join("");
  }
  if (typeof value === "object" && "strings" in value && "values" in value) {
    const tpl = value as { strings: readonly string[]; values: readonly unknown[] };
    return tpl.strings.reduce(
      (acc, chunk, idx) =>
        acc + chunk + (idx < tpl.values.length ? collectMarkup(tpl.values[idx]) : ""),
      "",
    );
  }
  return "";
}

function makeNote(id: string, contents: string, status: Annotation["status"] = "none"): Annotation {
  return {
    id,
    pageIndex: 0,
    rect: { x: 0.1, y: 0.1, width: 0.05, height: 0.05 },
    color: { r: 245, g: 158, b: 11, a: 255 },
    author: "Reviewer A",
    createdAt: null,
    inReplyTo: null,
    status,
    kind: { type: "note", contents },
  };
}

function makeFakeReplyEvent(initialValue: string) {
  const input = { value: initialValue };
  const feedback = { textContent: "", hidden: true };
  const item = {
    querySelector: (selector: string) => (selector === "[data-reply-error]" ? feedback : null),
  };
  const form = {
    querySelector: (selector: string) => (selector === ".reply-input" ? input : null),
    closest: (selector: string) => (selector === ".review-item" ? item : null),
  };
  const event = {
    preventDefault: vi.fn(),
    currentTarget: form,
  } as unknown as Event;
  return { event, input, feedback };
}

function makeFakeStatusEvent(nextValue: string) {
  const feedback = { textContent: "", hidden: true };
  const item = {
    querySelector: (selector: string) => (selector === "[data-status-error]" ? feedback : null),
  };
  const select = {
    value: nextValue,
    closest: (selector: string) => (selector === ".review-item" ? item : null),
  };
  const event = { target: select } as unknown as Event;
  return { event, select, feedback };
}

describe("Phase 99-5 (#1507): VellumDocxEditorOverlayElement undo coalescing", () => {
  it("coalesces consecutive typing per paragraph so 61 chars in paragraph 2 do not evict paragraph 1", () => {
    const el = new VellumDocxEditorOverlayElement();
    el.paragraphs = [
      { index: 0, text: "First" },
      { index: 1, text: "Second" },
    ];

    let p0 = "First";
    for (const ch of " edited") {
      p0 += ch;
      el.updateParagraphText(0, p0);
    }
    expect(p0).toBe("First edited");

    let p1 = "Second";
    const suffix = " abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWX";
    expect(suffix).toHaveLength(61);
    for (const ch of suffix) {
      p1 += ch;
      el.updateParagraphText(1, p1);
    }

    // One undo reverts all 61 characters in paragraph 2
    expect(el.undo()).toBe(true);
    expect(el.paragraphs).toEqual([
      { index: 0, text: "First edited" },
      { index: 1, text: "Second" },
    ]);

    // Second undo reverts all of paragraph 1's edit
    expect(el.undo()).toBe(true);
    expect(el.paragraphs).toEqual([
      { index: 0, text: "First" },
      { index: 1, text: "Second" },
    ]);
    expect(el.canUndo).toBe(false);

    // Redo replays both logical edits
    expect(el.redo()).toBe(true);
    expect(el.paragraphs[0]?.text).toBe("First edited");
    expect(el.redo()).toBe(true);
    expect(el.paragraphs[1]?.text).toBe(p1);
  });

  it("splits undo entries across paragraph switches, style toggles, backspacing to baseline, and resets", () => {
    const el = new VellumDocxEditorOverlayElement();
    el.paragraphs = [
      { index: 0, text: "A" },
      { index: 1, text: "B" },
    ];

    // Typing then backspacing back to original cancels the undo entry
    el.updateParagraphText(0, "Ax");
    el.updateParagraphText(0, "A");
    expect(el.canUndo).toBe(false);

    // Paragraph switch + style toggle break coalescing
    el.updateParagraphText(0, "A1");
    el.updateParagraphText(0, "A12");
    el.toggleParagraphStyle(0, "bold");
    el.updateParagraphText(0, "A123");
    el.updateParagraphText(1, "B1");
    el.updateParagraphText(0, "A1234");

    expect(el.undo()).toBe(true);
    expect(el.paragraphs[0]?.text).toBe("A123");
    expect(el.undo()).toBe(true);
    expect(el.paragraphs[1]?.text).toBe("B");
    expect(el.undo()).toBe(true);
    expect(el.paragraphs[0]?.text).toBe("A12");
    expect(el.undo()).toBe(true);
    expect(el.paragraphs[0]?.bold).toBeUndefined();
    expect(el.undo()).toBe(true);
    expect(el.paragraphs[0]?.text).toBe("A");
    expect(el.canUndo).toBe(false);
    expect(el.redo()).toBe(true);
    // No-op text update preserves redo stack
    el.updateParagraphText(0, "A12");
    expect(el.canRedo).toBe(true);

    // Document reload clears history and coalescing
    el.paragraphs = [{ index: 0, text: "New" }];
    expect(el.canUndo).toBe(false);
    expect(el.canRedo).toBe(false);
  });
});

describe("Phase 99-5 (#1542): Read-only review panel & confirmed reply/status updates", () => {
  it("disables reply/status controls and shows localized reason for DOCX documents", () => {
    const ctrl = new AnnotationController();
    ctrl.annotations = [makeNote("n1", "Existing DOCX note", "none")];
    const koMessages = getMessages("ko").ui;
    const enMessages = getMessages("en").ui;

    const docxState = {
      document: {
        id: "doc-1",
        title: "sample.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        pages: [{ pageIndex: 0, width: 612, height: 792, rotation: 0 }],
      },
      currentPage: 1,
      zoom: 1,
      rotation: 0,
      loading: false,
      error: null,
    };

    const koProps = buildShellReviewPanelProps({
      annotations: ctrl,
      messages: koMessages,
      viewerState: docxState,
      locale: "ko",
      onReviewFilterTypeChange: vi.fn(),
      onReviewFilterStatusChange: vi.fn(),
      onReviewFilterAuthorChange: vi.fn(),
      onJumpToAnnotation: vi.fn(),
      onSetAnnotationStatus: vi.fn(),
      onSubmitReply: vi.fn(),
    });
    expect(koProps.readOnly).toBe(true);
    expect(koProps.permissions?.readOnly).toBe(true);
    expect(koProps.readOnlyReason).toContain("읽기 전용");

    const markup = collectMarkup(renderAnnotationReviewPanel({ ...koProps, messages: koMessages }));
    expect(markup).toContain("data-review-readonly-notice");
    expect(markup).toContain(koProps.readOnlyReason ?? "");
    expect(markup.match(/\?disabled=true/g)).toHaveLength(3);
    expect(markup.match(/aria-describedby=review-readonly-notice/g)).toHaveLength(3);

    const enProps = buildShellReviewPanelProps({
      annotations: ctrl,
      messages: enMessages,
      viewerState: docxState,
      locale: "en",
      onReviewFilterTypeChange: vi.fn(),
      onReviewFilterStatusChange: vi.fn(),
      onReviewFilterAuthorChange: vi.fn(),
      onJumpToAnnotation: vi.fn(),
      onSetAnnotationStatus: vi.fn(),
      onSubmitReply: vi.fn(),
    });
    expect(enProps.readOnlyReason).toContain("read-only");

    // PDF document remains writable
    const pdfProps = buildShellReviewPanelProps({
      annotations: ctrl,
      messages: enMessages,
      viewerState: {
        ...docxState,
        document: { ...docxState.document, mimeType: "application/pdf" },
      },
      locale: "en",
      onReviewFilterTypeChange: vi.fn(),
      onReviewFilterStatusChange: vi.fn(),
      onReviewFilterAuthorChange: vi.fn(),
      onJumpToAnnotation: vi.fn(),
      onSetAnnotationStatus: vi.fn(),
      onSubmitReply: vi.fn(),
    });
    expect(pdfProps.readOnly).toBe(false);
    expect(pdfProps.readOnlyReason).toBeUndefined();
  });

  it("clears reply draft/input only on confirmed success and keeps input on failure", async () => {
    const messages = getMessages("ko").ui;
    const annot = makeNote("n1", "메모");

    // Sync failure -> keep input & show alert
    const failSync = makeFakeReplyEvent("검토 의견 QA");
    const draftSpy = vi.fn();
    handleReviewReplySubmit({
      event: failSync.event,
      annot,
      permissions: {},
      readOnly: false,
      locale: "ko",
      messages,
      onSubmitReply: () => null,
      onReplyDraftChange: draftSpy,
    });
    expect(failSync.input.value).toBe("검토 의견 QA");
    expect(draftSpy).not.toHaveBeenCalled();
    expect(failSync.feedback.hidden).toBe(false);
    expect(failSync.feedback.textContent).toContain("유지됩니다");

    // Async rejection -> keep input & show error message
    const failAsync = makeFakeReplyEvent("비동기 실패");
    handleReviewReplySubmit({
      event: failAsync.event,
      annot,
      permissions: {},
      readOnly: false,
      locale: "en",
      messages: getMessages("en").ui,
      onSubmitReply: () => Promise.reject(new Error("Write failed")),
      onReplyDraftChange: draftSpy,
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(failAsync.input.value).toBe("비동기 실패");
    expect(draftSpy).not.toHaveBeenCalled();
    expect(failAsync.feedback.textContent).toBe("Write failed");

    // Read-only programmatic submit -> ignored completely
    const roSubmit = makeFakeReplyEvent("차단됨");
    const roSpy = vi.fn(() => "reply-1");
    handleReviewReplySubmit({
      event: roSubmit.event,
      annot,
      permissions: { readOnly: true },
      readOnly: true,
      locale: "ko",
      messages,
      onSubmitReply: roSpy,
      onReplyDraftChange: draftSpy,
    });
    expect(roSpy).not.toHaveBeenCalled();
    expect(roSubmit.input.value).toBe("차단됨");

    // Success -> clears input & draft & error
    const okAsync = makeFakeReplyEvent("성공 답글");
    handleReviewReplySubmit({
      event: okAsync.event,
      annot,
      permissions: {},
      readOnly: false,
      locale: "ko",
      messages,
      onSubmitReply: () => Promise.resolve("reply-123"),
      onReplyDraftChange: draftSpy,
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(okAsync.input.value).toBe("");
    expect(draftSpy).toHaveBeenCalledWith("n1", "");
    expect(okAsync.feedback.hidden).toBe(true);
  });

  it("reverts status select on failure and forwards underlying mutation promises", async () => {
    const messages = getMessages("en").ui;
    const annot = makeNote("n1", "Note", "none");

    const failStatus = makeFakeStatusEvent("accepted");
    handleReviewStatusChange({
      event: failStatus.event,
      annot,
      previousStatus: "none",
      permissions: {},
      readOnly: false,
      locale: "en",
      messages,
      onStatusChange: () => Promise.resolve(false),
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(failStatus.select.value).toBe("none");
    expect(failStatus.feedback.hidden).toBe(false);
    expect(failStatus.feedback.textContent).toContain("Reverted");

    const okStatus = makeFakeStatusEvent("accepted");
    handleReviewStatusChange({
      event: okStatus.event,
      annot,
      previousStatus: "none",
      permissions: {},
      readOnly: false,
      locale: "en",
      messages,
      onStatusChange: () => true,
    });
    expect(okStatus.select.value).toBe("accepted");
    expect(okStatus.feedback.hidden).toBe(true);

    // createReviewMutationHandlers returns the real promise while still notifying emit
    const emit = vi.fn();
    const handlers = createReviewMutationHandlers(
      emit,
      {
        setAnnotationStatus: async () => false,
        replyToAnnotation: async () => "reply-99",
      },
      () => ({}),
    );
    expect(await handlers.onSetAnnotationStatus("n1", "accepted")).toBe(false);
    expect(await handlers.onSubmitReply("n1", "hi")).toBe("reply-99");
    expect(emit).toHaveBeenCalledTimes(2);
  });
});
