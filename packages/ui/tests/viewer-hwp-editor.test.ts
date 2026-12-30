import { enMessages, koMessages } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import { documentTools } from "../src/components/side-panels.js";
import { resolveToolsHubLabel, VellumToolsHubElement } from "../src/components/tools-hub-panel.js";
import type { ViewerShellProps } from "../src/components/viewer-shell.js";
import { deriveHwpExportFileName, isHwpMimeType } from "../src/controllers/viewer-hwp-editor.js";

function propsFor(mimeType: string, readOnly = false): ViewerShellProps {
  return {
    viewerState: {
      loaded: true,
      loading: false,
      currentPage: 1,
      zoom: 1,
      rotation: 0,
      document: { title: "doc", mimeType, pageCount: 1, pages: [] },
    },
    messages: koMessages.ui,
    readOnly,
    onCloseSignaturePanel: () => {},
  } as unknown as ViewerShellProps;
}

describe("viewer HWP editor integration", () => {
  it("recognizes HWP, HWPX, and HML MIME types", () => {
    expect(isHwpMimeType("application/x-hwp")).toBe(true);
    expect(isHwpMimeType("application/haansofthwpx")).toBe(true);
    expect(isHwpMimeType("application/haansofthml")).toBe(true);
    expect(isHwpMimeType("application/pdf")).toBe(false);
    expect(isHwpMimeType(undefined)).toBe(false);
  });

  it("derives clean export file names without double extensions", () => {
    expect(deriveHwpExportFileName("report.hwp", "hwpx")).toBe("report.hwpx");
    expect(deriveHwpExportFileName("draft.HWPX", "pdf")).toBe("draft.pdf");
    expect(deriveHwpExportFileName("memo.hml", "hwp")).toBe("memo.hwp");
    expect(deriveHwpExportFileName(undefined, "pdf")).toBe("document.pdf");
    expect(deriveHwpExportFileName("   ", "hml")).toBe("document.hml");
  });

  it("shows hwp-edit tool only for writable HWP/HWPX/HML documents", () => {
    for (const mime of [
      "application/x-hwp",
      "application/haansofthwpx",
      "application/haansofthml",
    ]) {
      const tools = documentTools(propsFor(mime, false));
      expect(tools.some((t) => t.tab === "hwp-edit")).toBe(true);
      expect(tools.find((t) => t.tab === "hwp-edit")?.label).toBe(koMessages.ui.toolHwpEdit);
      expect(documentTools(propsFor(mime, true)).some((t) => t.tab === "hwp-edit")).toBe(false);
    }
    expect(
      documentTools(propsFor("application/pdf", false)).some((t) => t.tab === "hwp-edit"),
    ).toBe(false);
  });

  it("resolves hwp-edit labels and keeps docked hwp-edit active in tools hub", () => {
    expect(resolveToolsHubLabel("hwp-edit", koMessages.ui)).toBe("HWP 편집");
    expect(resolveToolsHubLabel("hwp-edit", enMessages.ui)).toBe("HWP Edit");
    const hub = new VellumToolsHubElement();
    hub.docked = true;
    hub.openTool("hwp-edit");
    expect(hub.open).toBe(true);
    expect(hub.activeTab).toBe("hwp-edit");
  });
});
