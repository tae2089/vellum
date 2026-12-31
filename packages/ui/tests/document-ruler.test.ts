import { enMessages, koMessages } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import {
  computeRulerGeometry,
  documentRulerChrome,
  getDocumentRulerState,
  supportsDocumentRuler,
} from "../src/components/document-ruler.js";
import type { ViewerShellProps } from "../src/components/viewer-shell.js";

function makeProps(
  mimeType: string,
  owner: object = {},
  margins = { top: 72, right: 72, bottom: 72, left: 72 },
  width = 595,
): ViewerShellProps {
  return {
    viewerState: {
      loaded: true,
      loading: false,
      currentPage: 1,
      zoom: 1,
      rotation: 0,
      document: {
        title: "sample",
        mimeType,
        pageCount: 1,
        pages: [{ pageIndex: 0, width, height: 842, rotation: 0, margins }],
      },
    },
    messages: enMessages.ui,
    annotations: owner,
  } as unknown as ViewerShellProps;
}

describe("documentRulerChrome", () => {
  it("supports DOCX and HWP/HWPX/HML while hiding on PDF", () => {
    expect(
      supportsDocumentRuler(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ),
    ).toBe(true);
    expect(supportsDocumentRuler("application/x-hwp")).toBe(true);
    expect(supportsDocumentRuler("application/haansofthwpx")).toBe(true);
    expect(supportsDocumentRuler("application/pdf")).toBe(false);
    expect(documentRulerChrome(makeProps("application/pdf")).toggle).toBeUndefined();
  });

  it("computes accurate physical cm width and shaded margin percentages", () => {
    const docx = computeRulerGeometry(
      {
        pageIndex: 0,
        width: 595.28,
        height: 841.89,
        rotation: 0,
        margins: { top: 72, right: 72, bottom: 72, left: 72 },
      },
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      1,
      0,
    );
    expect(docx.totalCm).toBeCloseTo(21, 1);
    expect(docx.leftMarginPct).toBeCloseTo((72 / 595.28) * 100, 1);
    expect(docx.rightMarginPct).toBeCloseTo((72 / 595.28) * 100, 1);
    expect(docx.ticks.some((t) => t.major && t.cm === 10)).toBe(true);

    const hwp = computeRulerGeometry(
      {
        pageIndex: 0,
        width: 793.7,
        height: 1122.5,
        rotation: 0,
        margins: { top: 75.6, right: 113.4, bottom: 56.7, left: 113.4 },
      },
      "application/x-hwp",
      1.25,
      0,
    );
    expect(hwp.totalCm).toBeCloseTo(21, 1);
    expect(hwp.pageWidthPx).toBeCloseTo(793.7 * 1.25, 1);
    expect(hwp.leftMarginPct).toBeCloseTo((113.4 / 793.7) * 100, 1);
  });

  it("toggles ruler visibility cleanly and has localized ko/en labels", () => {
    const owner = {};
    const props = makeProps("application/x-hwp", owner);
    const initial = documentRulerChrome(props);
    expect(initial.toggle?.visible).toBe(true);
    expect(initial.bar).not.toBeTypeOf("symbol");

    const state = getDocumentRulerState(owner);
    state.visible = false;
    const hidden = documentRulerChrome(props);
    expect(hidden.toggle?.visible).toBe(false);
    expect(hidden.bar).toBeTypeOf("symbol");
    expect(koMessages.ui.hwpRulerToggle).toBe("눈금자");
    expect(enMessages.ui.hwpRulerToggle).toBe("Ruler");
  });
});
