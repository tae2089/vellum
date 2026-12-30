import { enMessages, koMessages, type RedactionRemainingLocation } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import {
  formatRemainingLocationItem,
  requestRemainingRedactionReview,
} from "../src/components/redaction-remaining-dialog.js";
import type { ViewerShellProps } from "../src/components/viewer-shell.js";
import { confirmRemainingRedactionLocations } from "../src/controllers/redaction-remaining-review.js";
import type { VellumViewerElement } from "../src/vellum-viewer.js";

vi.mock("../src/components/redaction-remaining-dialog.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/components/redaction-remaining-dialog.js")>();
  return {
    ...actual,
    requestRemainingRedactionReview: vi.fn(),
  };
});

const mockReview = vi.mocked(requestRemainingRedactionReview);
const SAMPLE_LOCATIONS: RedactionRemainingLocation[] = [
  { kind: "note", pageIndex: 2 },
  { kind: "attachment" },
];

describe("#3966 remaining redaction review dialog", () => {
  it("formats Korean and English location labels with zero PII", () => {
    // The button only chooses the tool; nothing is deleted yet (#4029).
    expect(koMessages.ui.remainingRedactionGoAndRedact).toBe("이동 후 영구 삭제 도구 선택");
    expect(formatRemainingLocationItem({ kind: "note", pageIndex: 2 }, koMessages.ui)).toBe(
      "메모 (3쪽)",
    );
    expect(formatRemainingLocationItem({ kind: "attachment" }, koMessages.ui)).toBe("첨부 파일");
    expect(formatRemainingLocationItem({ kind: "field", pageIndex: 1 }, koMessages.ui)).toBe(
      "입력 칸 (2쪽)",
    );
    expect(formatRemainingLocationItem({ kind: "link", pageIndex: 0 }, koMessages.ui)).toBe(
      "링크 (1쪽)",
    );
    expect(formatRemainingLocationItem({ kind: "bookmark" }, koMessages.ui)).toBe("책갈피");

    expect(formatRemainingLocationItem({ kind: "note", pageIndex: 2 }, enMessages.ui)).toBe(
      "Note (Page 3)",
    );
    expect(formatRemainingLocationItem({ kind: "attachment" }, enMessages.ui)).toBe("Attachment");
  });

  it("handles goto, goto-redact, continue, cancel, and xfdf bypass in confirmRemainingRedactionLocations", async () => {
    const setCurrentPage = vi.fn();
    const onSelectTool = vi.fn();
    const fakeHost = {
      shadowRoot: {} as ShadowRoot,
      readOnly: false,
      getEngine: () => ({
        getRemainingRedactionLocations: () => SAMPLE_LOCATIONS,
        setCurrentPage,
      }),
    } as unknown as VellumViewerElement;
    const props = { messages: koMessages.ui, onSelectTool } as unknown as ViewerShellProps;
    const base = {
      host: fakeHost,
      props,
      action: "save" as const,
      trigger: {} as HTMLButtonElement,
      signal: new AbortController().signal,
      unchanged: () => true,
    };

    mockReview.mockResolvedValueOnce({
      type: "goto",
      location: { kind: "note", pageIndex: 2 },
      selectRedact: false,
    });
    await expect(confirmRemainingRedactionLocations(base)).resolves.toBe(false);
    expect(setCurrentPage).toHaveBeenCalledWith(3);
    expect(onSelectTool).not.toHaveBeenCalled();

    mockReview.mockResolvedValueOnce({
      type: "goto",
      location: { kind: "note", pageIndex: 2 },
      selectRedact: true,
    });
    await expect(confirmRemainingRedactionLocations(base)).resolves.toBe(false);
    expect(setCurrentPage).toHaveBeenCalledWith(3);
    expect(onSelectTool).toHaveBeenCalledWith("redact");

    mockReview.mockResolvedValueOnce({ type: "continue" });
    await expect(confirmRemainingRedactionLocations(base)).resolves.toBe(true);

    mockReview.mockResolvedValueOnce({ type: "cancel" });
    await expect(confirmRemainingRedactionLocations(base)).resolves.toBe(false);

    mockReview.mockClear();
    await expect(confirmRemainingRedactionLocations({ ...base, action: "xfdf" })).resolves.toBe(
      true,
    );
    expect(mockReview).not.toHaveBeenCalled();
  });
});
