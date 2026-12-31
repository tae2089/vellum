import { enMessages, koMessages } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import { hwpEditChrome } from "../src/components/hwp-edit-chrome.js";
import type { ViewerShellProps } from "../src/components/viewer-shell.js";
import {
  applyHwpCharFormatChange,
  formatHwpEditError,
  getHwpEditState,
  isHwpMimeType,
  syncHwpDraftFromPageText,
} from "../src/controllers/hwp-edit-controller.js";
import {
  deriveHwpExportFileName,
  validateHwpExportPassword,
} from "../src/controllers/hwp-export-actions.js";

function makeProps(mimeType: string, readOnly = false, owner: object = {}): ViewerShellProps {
  return {
    viewerState: {
      loaded: true,
      loading: false,
      currentPage: 1,
      zoom: 1,
      rotation: 0,
      document: { title: "sample.hwp", mimeType, pageCount: 1, pages: [] },
    },
    messages: koMessages.ui,
    readOnly,
    annotations: { ...owner, tool: "select" },
    pageTexts: new Map([[0, { pageIndex: 0, fullText: "원본 문장", spans: [] }]]),
    onSelectTool: () => {},
  } as unknown as ViewerShellProps;
}

describe("Option D hwpEditChrome", () => {
  it("enables HWP edit mode only for writable HWP/HWPX/HML documents", () => {
    for (const mime of [
      "application/x-hwp",
      "application/haansofthwpx",
      "application/haansofthml",
    ]) {
      expect(isHwpMimeType(mime)).toBe(true);
      expect(hwpEditChrome(makeProps(mime, false)).available).toBe(true);
      expect(hwpEditChrome(makeProps(mime, true)).available).toBe(false);
    }
    expect(hwpEditChrome(makeProps("application/pdf", false)).available).toBe(false);
  });

  it("exposes rail and unified Text options only after switching to edit mode", () => {
    const owner = {};
    const props = makeProps("application/x-hwp", false, owner);
    const viewMode = hwpEditChrome(props);
    expect(viewMode.active).toBe(false);
    expect(viewMode.rail).toBeTypeOf("symbol"); // Lit nothing
    expect(viewMode.options).toBeTypeOf("symbol");

    viewMode.setActive(true);
    const editMode = hwpEditChrome(props);
    expect(editMode.active).toBe(true);
    expect(editMode.rail).not.toBeTypeOf("symbol");
    expect(editMode.options).not.toBeTypeOf("symbol");
    // Option D v2 edits directly on the A4 sheet rather than rendering a top inline bar.
    expect(editMode.inlineEditor).toBeTypeOf("symbol");
    const state = getHwpEditState(props.annotations, props.viewerState.document);
    expect(state.draftText).toBe("원본 문장");

    state.tool = "paragraph";
    expect(hwpEditChrome(props).inlineEditor).toBeTypeOf("symbol");
  });

  it("formats raw and normalized memo_overlap errors into localized text", () => {
    const raw = JSON.stringify({
      ok: false,
      code: "memo_overlap",
      message: "이미 메모가 있는 범위",
    });
    expect(formatHwpEditError(new Error(raw), enMessages.ui)).toBe(
      "A memo already exists on this paragraph.",
    );
    expect(formatHwpEditError(new Error(raw), koMessages.ui)).toBe(
      "이 문단에는 이미 메모가 있습니다.",
    );
    expect(
      formatHwpEditError(new Error('HWP "insertMemo" failed [memo_overlap]: dup'), enMessages.ui),
    ).toBe("A memo already exists on this paragraph.");
    expect(
      formatHwpEditError(new Error('{"ok":false,"message":"custom failure"}'), enMessages.ui),
    ).toBe("custom failure");
    expect(formatHwpEditError(new Error('{"ok":false}'), enMessages.ui)).toBe(
      "Could not apply edit.",
    );
  });

  it("renders memo management strip only in memo mode when memos exist", () => {
    const props = makeProps("application/x-hwp", false, {});
    const chrome = hwpEditChrome(props);
    chrome.setActive(true);
    const state = getHwpEditState(props.annotations, props.viewerState.document);
    state.tool = "memo";
    expect(hwpEditChrome(props).inlineEditor).toBeTypeOf("symbol");

    state.snapshot = {
      sectionCount: 1,
      paragraphCount: 1,
      canUndo: true,
      canRedo: false,
      tables: [],
      pictures: [],
      memos: [{ id: 1, author: "검토자", text: "확인 필요", sectionIndex: 0, paraIndex: 0 }],
    };
    expect(hwpEditChrome(props).inlineEditor).not.toBeTypeOf("symbol");
  });

  it("keeps dirty draft text when page text refreshes and has ko/en labels", () => {
    const state = getHwpEditState({}, makeProps("application/x-hwp").viewerState.document);
    syncHwpDraftFromPageText(state, "초기");
    state.draftText = "수정 초안";
    state.dirty = true;
    syncHwpDraftFromPageText(state, "다른 텍스트");
    expect(state.draftText).toBe("수정 초안");
    expect(koMessages.ui.modeEdit).toBe("편집");
    expect(enMessages.ui.modeEdit).toBe("Edit");
  });

  it("applies char formatting only to the selected text range and falls back to full paragraph", async () => {
    const calls: unknown[] = [];
    const viewer = {
      readOnly: false,
      requestUpdate: () => {},
      refreshAfterDocumentChange: () => {},
      getEngine: () => ({
        applyHwpEdit: async (cmd: unknown) => {
          calls.push(cmd);
          return { applied: true, pageCount: 1, op: "applyCharFormat" };
        },
      }),
    } as unknown as Parameters<typeof applyHwpCharFormatChange>[0];
    const state = getHwpEditState({}, makeProps("application/x-hwp").viewerState.document);
    state.committedText = "Vellum 한글 테스트";
    state.draftText = "Vellum 한글 테스트";
    state.selectionStart = 7;
    state.selectionEnd = 9;
    state.inputFocused = true;

    await applyHwpCharFormatChange(viewer, state, { color: "#dc2626" });
    expect(state.inputFocused).toBe(false);
    expect(calls[0]).toMatchObject({
      op: "applyCharFormat",
      start: 7,
      end: 9,
      format: { color: "#dc2626" },
    });

    state.selectionStart = 0;
    state.selectionEnd = 0;
    await applyHwpCharFormatChange(viewer, state, { bold: true });
    expect(calls[1]).toMatchObject({
      op: "applyCharFormat",
      start: 0,
      end: "Vellum 한글 테스트".length,
      format: { bold: true },
    });
  });

  it("derives clean export names and enforces HWP/HWPX encryption guards", () => {
    expect(deriveHwpExportFileName("report.hwp", "hwpx")).toBe("report.hwpx");
    expect(deriveHwpExportFileName("notes.HML", "pdf")).toBe("notes.pdf");
    expect(deriveHwpExportFileName(undefined, "hwp")).toBe("document.hwp");

    expect(validateHwpExportPassword("hwpx", "secret", "secret", koMessages.ui)).toEqual({
      ok: true,
      password: "secret",
    });
    expect(validateHwpExportPassword("hwp", "a", "b", koMessages.ui).ok).toBe(false);
    expect(validateHwpExportPassword("hml", "secret", "secret", koMessages.ui).ok).toBe(false);
    expect(validateHwpExportPassword("pdf", "secret", "", koMessages.ui).ok).toBe(false);
  });
});
