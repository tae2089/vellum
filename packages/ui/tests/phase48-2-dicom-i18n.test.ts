import { koMessages, type PdfSignatureReport } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import { VellumContentEditOverlayElement } from "../src/components/content-edit-overlay.js";
import { VellumDicomCineControlsElement } from "../src/components/dicom-cine-controls.js";
import { VellumDocxReviewBarElement } from "../src/components/docx-review-bar.js";
import { renderSignaturePopover } from "../src/components/signature-status.js";
import { VellumWorkspaceElement } from "../src/components/vellum-workspace.js";

function collectMarkupText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(collectMarkupText).join("");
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

describe("Phase 48-2: DICOM cine controls & Korean i18n fixes", () => {
  it("#1543 includes custom positive fps in options and emits matching fps on toggle", () => {
    const el = new VellumDicomCineControlsElement();
    el.totalFrames = 8;
    el.fps = 2;
    let detail: { playing: boolean; fps: number } | null = null;
    el.addEventListener("vellum-cine-toggle", (e) => {
      detail = (e as CustomEvent<{ playing: boolean; fps: number }>).detail;
    });
    const html = collectMarkupText(el.render());
    expect(html).toContain("value=2");
    (el as unknown as { togglePlay(): void }).togglePlay();
    expect(detail).toEqual({ playing: true, fps: 2 });
  });

  it("#1313 clamps frameIndex and counter when totalFrames shrinks 20 -> 3 -> 1", () => {
    const el = new VellumDicomCineControlsElement();
    el.totalFrames = 20;
    el.frameIndex = 19;

    el.totalFrames = 3;
    el.willUpdate(new Map([["totalFrames", 20]]));
    expect(el.frameIndex).toBe(2);
    expect(collectMarkupText(el.render())).toContain("Frame 3 / 3");

    el.totalFrames = 1;
    el.willUpdate(new Map([["totalFrames", 3]]));
    expect(el.frameIndex).toBe(0);
    expect(collectMarkupText(el.render())).toContain("Frame 1 / 1");
  });

  it("#1540 renders Korean labels without leftover English strings across panels", () => {
    const report: PdfSignatureReport = {
      hasSignatures: true,
      signatures: [
        {
          index: 0,
          fieldName: "Sig1",
          status: "unverified",
          coversWholeDocument: false,
          byteRange: [0, 10, 20, 30],
          contentsByteLength: 10,
          cryptographicallyVerified: false,
          certificate: {},
        },
      ],
    };
    const sigHtml = collectMarkupText(
      renderSignaturePopover(report, true, koMessages.ui, () => {}),
    );
    expect(sigHtml).toContain("아니오");
    expect(sigHtml).toContain("바이트: 10");
    expect(sigHtml).toContain("미검증 서명자");
    expect(sigHtml).toContain("발급자");
    expect(sigHtml).not.toContain("Unverified Signer");
    expect(sigHtml).not.toContain("Bytes: 10");

    const review = new VellumDocxReviewBarElement();
    review.locale = "ko";
    review.changes = [
      { id: "c1", type: "insert", text: "추가", author: "Kim", date: "2026-12-26" },
    ];
    const reviewHtml = collectMarkupText(review.render());
    expect(reviewHtml).toContain("변경 모두 수락");
    expect(reviewHtml).toContain("삽입");
    expect(reviewHtml).not.toContain("All");
    expect(reviewHtml).not.toContain(">INS<");

    const cine = new VellumDicomCineControlsElement();
    cine.locale = "ko";
    cine.totalFrames = 3;
    expect(collectMarkupText(cine.render())).toContain("프레임 1 / 3");

    const ws = new VellumWorkspaceElement();
    ws.locale = "ko";
    ws.splitMode = true;
    const wsHtml = collectMarkupText((ws as unknown as { render(): unknown }).render());
    expect(wsHtml).toContain("+ 탭");
    expect(wsHtml).toContain("분할 보기");
    expect(wsHtml).toContain("작업공간 탭");
    expect(wsHtml).toContain("문서 1");
    expect(wsHtml).not.toContain("Split View");
    expect(wsHtml).not.toContain("Secondary pane tab");

    const edit = new VellumContentEditOverlayElement();
    edit.locale = "ko";
    const editHtml = collectMarkupText((edit as unknown as { render(): unknown }).render());
    expect(editHtml).toContain("내용 편집 오버레이");
    expect(editHtml).not.toContain("Content Edit Overlay");
  });
});
