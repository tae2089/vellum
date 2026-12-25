import { getMessages } from "@vellum/core";
import { describe, expect, it } from "vitest";
import { VellumHwpEditorElement } from "../src/components/hwp-editor.js";

describe("Phase 42: <vellum-hwp-editor>", () => {
  it("exports standalone HWP/HWPX editor custom element class", () => {
    expect(typeof VellumHwpEditorElement).toBe("function");
    const el = new VellumHwpEditorElement();
    expect(el.locale).toBe("ko");
    expect(el.contentLossWarnings).toEqual([]);
  });

  it("provides localized ko/en strings for formatting, alignment, insert, and textarea (#1080)", () => {
    const ko = getMessages("ko").ui;
    const en = getMessages("en").ui;
    expect(ko.hwpBold).toBe("굵게");
    expect(ko.hwpItalic).toBe("기울임");
    expect(ko.hwpUnderline).toBe("밑줄");
    expect(ko.hwpAlignCenter).toBe("가운데 정렬");
    expect(ko.hwpInsertTable).toBe("표 삽입");
    expect(ko.hwpInsertMemo).toBe("메모 삽입");
    expect(ko.hwpInsertParagraph).toBe("문단 추가");
    expect(ko.hwpParagraphEditorLabel).toBe("HWP 문단 편집기");

    expect(en.hwpBold).toBe("Bold");
    expect(en.hwpItalic).toBe("Italic");
    expect(en.hwpUnderline).toBe("Underline");
    expect(en.hwpAlignCenter).toBe("Center");
    expect(en.hwpInsertTable).toBe("+Table");
    expect(en.hwpInsertMemo).toBe("+Memo");
    expect(en.hwpInsertParagraph).toBe("+Para");
    expect(en.hwpParagraphEditorLabel).toBe("HWP paragraph editor");
  });
});
