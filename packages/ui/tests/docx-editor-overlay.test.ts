import { describe, expect, it, vi } from "vitest";
import { VellumDocxEditorOverlayElement } from "../src/components/docx-editor-overlay.js";

describe("VellumDocxEditorOverlayElement", () => {
  it("tracks paragraph edits, style toggles, and emits vellum-docx-save", () => {
    const el = new VellumDocxEditorOverlayElement();
    el.locale = "ko";
    el.paragraphs = [
      { index: 0, text: "제목" },
      { index: 1, text: "본문", bold: false },
    ];

    el.updateParagraphText(0, "수정된 제목");
    el.toggleParagraphStyle(1, "bold");
    el.toggleParagraphStyle(1, "italic");

    const spy = vi.fn();
    el.addEventListener("vellum-docx-save", spy);
    el.handleSave();

    expect(spy).toHaveBeenCalledTimes(1);
    const event = spy.mock.calls[0]?.[0] as CustomEvent;
    expect(event.detail).toEqual([
      { index: 0, text: "수정된 제목" },
      { index: 1, text: "본문", bold: true, italic: true },
    ]);
  });
});
