import { enMessages, type ViewerState } from "@vellum-sdk/core";
import { isDirectiveResult, isTemplateResult } from "lit/directive-helpers.js";
import { describe, expect, it, vi } from "vitest";
import { renderViewerShell } from "../src/components/viewer-shell.js";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import { SearchController } from "../src/controllers/search-controller.js";
import { renderedStyles } from "./element-style-fixture.js";

function makeBaseState(overrides: Partial<ViewerState> = {}): ViewerState {
  return {
    loaded: false,
    loading: false,
    loadProgress: null,
    error: null,
    errorCode: null,
    document: null,
    currentPage: 1,
    zoom: 1,
    rotation: 0,
    crossOriginIsolated: true,
    ...overrides,
  };
}

function collectMarkupText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(collectMarkupText).join("");
  if (isDirectiveResult(value)) {
    return collectMarkupText(
      (value as { values: unknown[] }).values.filter((v) => isTemplateResult(v)),
    );
  }
  if (value && typeof value === "object" && "strings" in value) {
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

function renderShell(overrides: {
  viewerState?: ViewerState;
  passwordModalOpen?: boolean;
  passwordError?: string;
}) {
  return renderViewerShell({
    viewerState: overrides.viewerState ?? makeBaseState(),
    messages: enMessages.ui,
    sidebarOpen: false,
    sidebarTab: "thumbnails",
    searchOpen: false,
    signatureModalOpen: false,
    passwordModalOpen: overrides.passwordModalOpen ?? false,
    passwordError: overrides.passwordError ?? "",
    redacting: false,
    viewMode: "continuous",
    theme: "light",
    pageTexts: new Map(),
    pageFormFields: new Map(),
    pageLinks: new Map(),
    onFormFieldChange: vi.fn(),
    search: new SearchController(),
    annotations: new AnnotationController(),
    onToggleSidebar: vi.fn(),
    onSelectSidebarTab: vi.fn(),
    onToggleSearch: vi.fn(),
    onOpenFileClick: vi.fn(),
    onFileInputChange: vi.fn(),
    onMergePdfClick: vi.fn(),
    onMergePdfFile: vi.fn(),
    onSavePdf: vi.fn(),
    onFlattenPdf: vi.fn(),
    onDropFile: vi.fn(),
    onGoToPage: vi.fn(),
    onRotatePage: vi.fn(),
    onMovePage: vi.fn(),
    onDeletePage: vi.fn(),
    onExtractPage: vi.fn(),
    onZoomChange: vi.fn(),
    onFitWidth: vi.fn(),
    onFitPage: vi.fn(),
    onViewModeChange: vi.fn(),
    onRotate: vi.fn(),
    onPrint: vi.fn(),
    onThemeChange: vi.fn(),
    onSearchQueryChange: vi.fn(),
    onSearchSubmit: vi.fn(),
    onSearchNext: vi.fn(),
    onSearchPrev: vi.fn(),
    onRedactMatches: vi.fn(),
    onSearchClose: vi.fn(),
    onSelectTool: vi.fn(),
    onNoteTextChange: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onDeleteAnnotation: vi.fn(),
    onApplyRedactions: vi.fn(),
    onExportXfdf: vi.fn(),
    onImportXfdfClick: vi.fn(),
    onImportXfdfFile: vi.fn(),
    onSelectAnnotation: vi.fn(),
    onAnnotPointerStart: vi.fn(),
    onAnnotPointerMove: vi.fn(),
    onAnnotPointerEnd: vi.fn(),
    onSignatureApply: vi.fn(),
    onSignatureClose: vi.fn(),
    onPasswordSubmit: vi.fn(),
    onPasswordCancel: vi.fn(),
  });
}

describe("password-modal & load-progress shell", () => {
  it("renders progressbar when loading with loadProgress", () => {
    const shell = renderShell({
      viewerState: makeBaseState({
        loading: true,
        loadProgress: { loaded: 50, total: 100, ratio: 0.5 },
      }),
    });
    expect(collectMarkupText(shell)).toContain('role="progressbar"');
    expect(renderedStyles(shell)).toContainEqual({ width: "50%" });
  });

  it("renders vellum-password-modal with errorMessage when passwordModalOpen is true", () => {
    const out = collectMarkupText(
      renderShell({ passwordModalOpen: true, passwordError: "Incorrect password." }),
    );
    expect(out).toContain("vellum-password-modal");
    expect(out).toContain("Incorrect password.");
  });

  it("omits password modal and progressbar when idle", () => {
    const out = collectMarkupText(renderShell({}));
    expect(out).not.toContain("vellum-password-modal");
    expect(out).not.toContain('role="progressbar"');
  });
});
