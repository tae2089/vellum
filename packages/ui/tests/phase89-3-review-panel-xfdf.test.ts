import { type Annotation, enMessages, koMessages, type ViewerState } from "@vellum/core";
import { describe, expect, it, vi } from "vitest";
import { renderAnnotationReviewPanel } from "../src/components/annotation-review-panel.js";
import { renderAnnotationToolbar } from "../src/components/annotation-toolbar.js";
import {
  buildXfdfExportScope,
  formatXfdfExportScopeMessage,
  hasActiveReviewFilters,
} from "../src/controllers/annotation-filter.js";
import { createViewerShellActions } from "../src/controllers/viewer-actions.js";

function collectMarkupText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (typeof value === "boolean") return String(value);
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

function makeAnnot(
  id: string,
  type: "note" | "rectangle" | "ink" | "highlight",
  author: string,
  contents: string,
  inReplyTo: string | null = null,
  status: Annotation["status"] = "none",
): Annotation {
  const base = {
    id,
    pageIndex: 0,
    rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
    color: { r: 37, g: 99, b: 235, a: 255 },
    author,
    createdAt: "2026-12-27T00:00:00.000Z",
    inReplyTo,
    status,
  };
  if (type === "note") {
    return { ...base, kind: { type: "note", contents } };
  }
  if (type === "highlight") {
    return { ...base, kind: { type: "highlight", quads: [] } };
  }
  if (type === "ink") {
    return { ...base, kind: { type: "ink", strokes: [], strokeWidth: 0.004 } };
  }
  return { ...base, kind: { type: "rectangle", strokeWidth: 0.004, fill: null } };
}

function makeToolbarProps(overrides: Partial<Parameters<typeof renderAnnotationToolbar>[0]> = {}) {
  return {
    tool: "select" as const,
    noteText: "",
    stampPreset: "APPROVED" as const,
    history: { canUndo: false, canRedo: false, undoCount: 0, redoCount: 0 },
    hasSelection: false,
    pendingRedactionCount: 0,
    redacting: false,
    annotationsSupported: true,
    messages: enMessages.ui,
    onSelectTool: vi.fn(),
    onStampPresetChange: vi.fn(),
    onAddWatermark: vi.fn(),
    onNoteTextChange: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onDelete: vi.fn(),
    onApplyRedactions: vi.fn(),
    onExportXfdf: vi.fn(),
    onImportXfdfClick: vi.fn(),
    onImportXfdfFile: vi.fn(),
    ...overrides,
  };
}

function getExportButtonDisabledExpr(tpl: unknown): unknown {
  const flat = (value: unknown): unknown[] => {
    if (!value || typeof value !== "object") return [];
    if ("values" in value && Array.isArray((value as { values: unknown[] }).values)) {
      return (value as { values: unknown[] }).values.flatMap((v) => [v, ...flat(v)]);
    }
    return [];
  };
  const tplObj = tpl as { strings: TemplateStringsArray; values: unknown[] };
  for (let i = 0; i < tplObj.strings.length; i++) {
    if (tplObj.strings[i]?.includes('data-action="export-xfdf"')) {
      return tplObj.values[i];
    }
  }
  void flat;
  return undefined;
}

describe("Phase 89-3 review panel & XFDF UI regressions", () => {
  it("#1575 disables Export XFDF on unsupported Office formats while keeping PDF copy export enabled", () => {
    expect(
      getExportButtonDisabledExpr(
        renderAnnotationToolbar(
          makeToolbarProps({
            annotationsSupported: false,
            xfdfExportSupported: false,
            permissions: { canCopy: true, canPrint: true, canModify: false, canAnnotate: false },
          }),
        ),
      ),
    ).toBe(true);

    expect(
      getExportButtonDisabledExpr(
        renderAnnotationToolbar(
          makeToolbarProps({
            annotationsSupported: false,
            permissions: { canCopy: true, canPrint: true, canModify: false, canAnnotate: false },
          }),
        ),
      ),
    ).toBe(true);

    // PDF with canAnnotate=false and canCopy=true still allows exporting XFDF (#1153).
    expect(
      getExportButtonDisabledExpr(
        renderAnnotationToolbar(
          makeToolbarProps({
            annotationsSupported: false,
            xfdfExportSupported: true,
            permissions: { canCopy: true, canPrint: true, canModify: false, canAnnotate: false },
          }),
        ),
      ),
    ).toBe(false);

    expect(
      getExportButtonDisabledExpr(
        renderAnnotationToolbar(
          makeToolbarProps({
            annotationsSupported: true,
            xfdfExportSupported: true,
            permissions: { canCopy: false, canPrint: true, canModify: true, canAnnotate: true },
          }),
        ),
      ),
    ).toBe(true);
  });

  it("#1575 prevents 0-byte XFDF download or empty event for Office MIME types and empty output", async () => {
    const officeMimes = [
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ];
    for (const mimeType of officeMimes) {
      const host = new EventTarget();
      const eventSpy = vi.fn();
      host.addEventListener("vellum-xfdf-export", eventSpy);
      const exportXfdf = vi.fn(async () => "");
      const actions = createViewerShellActions({
        host,
        renderRoot: () => document.createDocumentFragment(),
        getEngine: () => ({}) as never,
        getViewerState: () =>
          ({ loaded: true, document: { mimeType, pageCount: 1, pages: [] } }) as ViewerState,
        getUi: () => ({ sidebarOpen: true, searchOpen: false, theme: "light" }),
        patch: vi.fn(),
        renderer: {} as never,
        search: {} as never,
        annotations: { permissions: {} } as never,
        loadDocument: vi.fn(),
        mergeDocument: vi.fn(),
        extractPages: vi.fn(),
        saveDocument: vi.fn(),
        exportXfdf,
        importXfdf: vi.fn(),
        applyRedactions: vi.fn(),
        goToPage: vi.fn(),
        runPageMutation: vi.fn(),
        refreshAfterChange: vi.fn(),
        triggerRerender: vi.fn(),
        emitError: vi.fn(),
        emitMutation: vi.fn(),
        handleAnnotStart: vi.fn(),
        handleAnnotEnd: vi.fn(),
        closeSignatureModal: vi.fn(),
        toggleSignaturePanel: vi.fn(),
        closeSignaturePanel: vi.fn(),
        onToggleWarnings: vi.fn(),
        onDismissWarnings: vi.fn(),
        submitPassword: vi.fn(),
        cancelPassword: vi.fn(),
        requestUpdate: vi.fn(),
      });
      actions.exportXfdf();
      await Promise.resolve();
      expect(exportXfdf).not.toHaveBeenCalled();
      expect(eventSpy).not.toHaveBeenCalled();
    }

    // Even on PDF, empty/whitespace XFDF must not dispatch or save a 0-byte file.
    const host = new EventTarget();
    const eventSpy = vi.fn();
    host.addEventListener("vellum-xfdf-export", eventSpy);
    const emptyPdfExport = vi.fn(async () => "   ");
    const pdfActions = createViewerShellActions({
      host,
      renderRoot: () => document.createDocumentFragment(),
      getEngine: () => ({}) as never,
      getViewerState: () =>
        ({
          loaded: true,
          document: { mimeType: "application/pdf", pageCount: 1, pages: [] },
        }) as ViewerState,
      getUi: () => ({ sidebarOpen: true, searchOpen: false, theme: "light" }),
      patch: vi.fn(),
      renderer: {} as never,
      search: {} as never,
      annotations: { permissions: {} } as never,
      loadDocument: vi.fn(),
      mergeDocument: vi.fn(),
      extractPages: vi.fn(),
      saveDocument: vi.fn(),
      exportXfdf: emptyPdfExport,
      importXfdf: vi.fn(),
      applyRedactions: vi.fn(),
      goToPage: vi.fn(),
      runPageMutation: vi.fn(),
      refreshAfterChange: vi.fn(),
      triggerRerender: vi.fn(),
      emitError: vi.fn(),
      emitMutation: vi.fn(),
      handleAnnotStart: vi.fn(),
      handleAnnotEnd: vi.fn(),
      closeSignatureModal: vi.fn(),
      toggleSignaturePanel: vi.fn(),
      closeSignaturePanel: vi.fn(),
      onToggleWarnings: vi.fn(),
      onDismissWarnings: vi.fn(),
      submitPassword: vi.fn(),
      cancelPassword: vi.fn(),
      requestUpdate: vi.fn(),
    });
    pdfActions.exportXfdf();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(emptyPdfExport).toHaveBeenCalledTimes(1);
    expect(eventSpy).not.toHaveBeenCalled();
  });

  it("#1173 distinguishes visible vs actual XFDF export counts/replies without copying author or body text", () => {
    const secretAuthor = "SYNTH_SECRET_AUTHOR_ALPHA";
    const secretBody = "SYNTH_PRIVATE_BODY_TEXT_123";
    const annots: Annotation[] = [
      makeAnnot("n1", "note", secretAuthor, secretBody, null, "accepted"),
      makeAnnot("r1", "note", "SYNTH_REVIEWER_BETA", "SYNTH_REPLY_BODY_456", "n1"),
      makeAnnot("rect1", "rectangle", "SYNTH_REVIEWER_GAMMA", "", null, "none"),
      makeAnnot("ink1", "ink", "SYNTH_REVIEWER_DELTA", "", null, "completed"),
      makeAnnot("r2", "note", secretAuthor, "SYNTH_REPLY_BODY_789", "ink1"),
    ];

    expect(
      hasActiveReviewFilters({ filterType: "all", filterStatus: "all", filterAuthor: "   " }),
    ).toBe(false);
    expect(
      hasActiveReviewFilters({ filterType: "ink", filterStatus: "all", filterAuthor: "" }),
    ).toBe(true);

    // Partial filter (only note n1 + its reply r1 visible; all 3 top-level + 2 replies exported).
    const partial = buildXfdfExportScope(annots, {
      filterType: "note",
      filterStatus: "all",
      filterAuthor: "",
    });
    expect(partial).toMatchObject({
      filtersActive: true,
      exportMode: "all",
      visibleCount: 1,
      visibleReplyCount: 1,
      exportCount: 3,
      exportReplyCount: 2,
    });
    const enPartialMsg = formatXfdfExportScopeMessage(enMessages.ui, partial);
    const koPartialMsg = formatXfdfExportScopeMessage(koMessages.ui, partial);
    expect(enPartialMsg).toContain("1 annotations (1 replies)");
    expect(enPartialMsg).toContain("all annotations");
    expect(enPartialMsg).toContain("3 annotations (2 replies)");
    expect(koPartialMsg).toContain("주석 1건(답글 1건)");
    expect(koPartialMsg).toContain("전체 주석");
    expect(koPartialMsg).toContain("주석 3건(답글 2건)");
    for (const text of [enPartialMsg, koPartialMsg, partial.scopeKey]) {
      expect(text).not.toContain(secretAuthor);
      expect(text).not.toContain(secretBody);
      expect(text).not.toContain("SYNTH_REPLY_BODY_456");
    }

    // Empty-result filter (0 visible, all 3 top-level + 2 replies exported).
    const empty = buildXfdfExportScope(annots, {
      filterType: "all",
      filterStatus: "all",
      filterAuthor: `${secretAuthor}_NO_MATCH`,
    });
    expect(empty).toMatchObject({
      filtersActive: true,
      visibleCount: 0,
      visibleReplyCount: 0,
      exportCount: 3,
      exportReplyCount: 2,
    });
    expect(empty.scopeKey).not.toContain(secretAuthor);
    expect(formatXfdfExportScopeMessage(enMessages.ui, empty)).toContain(
      "0 annotations (0 replies)",
    );

    // Selected export plan uses actual selected counts and changes scopeKey when target changes.
    const selected = buildXfdfExportScope(
      annots,
      { filterType: "ink", filterStatus: "all", filterAuthor: "" },
      new Set(["ink1", "r2"]),
    );
    expect(selected).toMatchObject({
      exportMode: "selected",
      visibleCount: 1,
      visibleReplyCount: 1,
      exportCount: 1,
      exportReplyCount: 1,
    });
    expect(formatXfdfExportScopeMessage(enMessages.ui, selected)).toContain("selected annotations");
    expect(selected.scopeKey).not.toBe(partial.scopeKey);
    const changed = buildXfdfExportScope(
      [...annots, makeAnnot("r3", "note", "SYNTH_E", "NEW", "ink1")],
      { filterType: "note", filterStatus: "all", filterAuthor: "" },
    );
    expect(changed.scopeKey).not.toBe(partial.scopeKey);
  });

  it("#1632 marks the active dynamic annotation type option as selected on render", () => {
    const ink = makeAnnot("ink-1", "ink", "SYNTH_A", "");
    const rect = makeAnnot("rect-1", "rectangle", "SYNTH_B", "");
    const tpl = renderAnnotationReviewPanel({
      annotations: [ink],
      repliesByParent: new Map(),
      selectedId: null,
      filterType: "ink",
      filterStatus: "all",
      filterAuthor: "",
      messages: enMessages.ui,
      onFilterTypeChange: vi.fn(),
      onFilterStatusChange: vi.fn(),
      onFilterAuthorChange: vi.fn(),
      onJumpToAnnotation: vi.fn(),
      onStatusChange: vi.fn(),
      onSubmitReply: vi.fn(),
    });
    const markup = collectMarkupText(tpl);
    expect(markup).toContain("value=ink ?selected=true");
    expect(markup).toContain("value=rectangle ?selected=false");
    expect(markup).toContain('value="all" ?selected=false');
    void rect;
  });
});
