import type { Annotation, FormField } from "@vellum-sdk/core";
import { enMessages } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { renderAnnotationLayer } from "../src/components/annotation-layer.js";
import { renderFormLayer } from "../src/components/form-layer.js";
import { renderViewerSidebar } from "../src/components/viewer-sidebar.js";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import { dispatchViewerShortcut } from "../src/controllers/keyboard-controller.js";
import { buildPrintDocumentHtml } from "../src/controllers/print-controller.js";
import { createViewerShellActions } from "../src/controllers/viewer-actions.js";
import { renderedStyles } from "./element-style-fixture.js";

function makeBaseActions(overrides: Record<string, unknown> = {}) {
  const saveDocument = vi.fn(async () => new Uint8Array([1, 2, 3]));
  const mergeDocument = vi.fn(async () => {});
  const runPageMutation = vi.fn(async () => {});
  const applyRedactions = vi.fn(async () => ({
    pagesModified: 1,
    removedObjects: 1,
    appliedRegions: 1,
  }));
  return {
    saveDocument,
    mergeDocument,
    runPageMutation,
    applyRedactions,
    actions: createViewerShellActions({
      host: {} as HTMLElement,
      renderRoot: { querySelector: () => null } as unknown as HTMLElement,
      getEngine: () => ({ applyRedactions }) as never,
      getViewerState: () => ({ document: { title: "doc.pdf" } }) as never,
      getUi: () => ({ sidebarOpen: true, searchOpen: false, theme: "light" }),
      patch: () => {},
      renderer: { updateFormField: vi.fn() } as never,
      search: {
        hasSearched: true,
        matches: [
          { pageIndex: 0, text: "x", rects: [{ left: 0.1, top: 0.1, width: 0.1, height: 0.02 }] },
        ],
        clear: vi.fn(),
      } as never,
      annotations: { annotations: [], permissions: {} } as never,
      loadDocument: async () => {},
      mergeDocument,
      extractPages: async () => new Uint8Array(),
      saveDocument,
      exportXfdf: async () => "",
      importXfdf: async () => 0,
      applyRedactions: async () => ({ pagesModified: 0, removedObjects: 0, appliedRegions: 0 }),
      goToPage: () => {},
      runPageMutation,
      refreshAfterChange: () => {},
      triggerRerender: () => {},
      emitError: () => {},
      emitMutation: () => {},
      handleAnnotStart: () => {},
      handleAnnotEnd: () => {},
      closeSignatureModal: () => {},
      toggleSignaturePanel: () => {},
      closeSignaturePanel: () => {},
      submitPassword: () => {},
      cancelPassword: () => {},
      requestUpdate: () => {},
      ...overrides,
    }),
  };
}

describe("Batch 15: save annotations, print layout, readOnly, freeText zoom, reply hide, horizontal markup", () => {
  it("#530 includes annotations on Save PDF when annotations exist", () => {
    const annot: Annotation = {
      id: "sq-1",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
      color: { r: 255, g: 0, b: 0, a: 255 },
      author: null,
      createdAt: null,
      kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
    };
    const withAnnots = makeBaseActions({ annotations: { annotations: [annot], permissions: {} } });
    withAnnots.actions.savePdf();
    expect(withAnnots.saveDocument).toHaveBeenCalledWith({ includeAnnotations: true });

    const clean = makeBaseActions({ annotations: { annotations: [], permissions: {} } });
    clean.actions.savePdf();
    expect(clean.saveDocument).toHaveBeenCalledWith(undefined);
  });

  it("#556 prints each page inside a single sheet with landscape support", () => {
    const html = buildPrintDocumentHtml(
      ["data:image/png;base64,AA", "data:image/png;base64,BB"],
      "Mix",
      ["portrait", "landscape"],
    );
    expect(html).toContain("@page landscape { size: landscape; margin: 0; }");
    expect(html).toContain("height: 100vh");
    expect(html).toContain("max-height: 100%");
    expect(html).toContain("object-fit: contain");
    expect(html).toContain('class="print-page landscape"');
  });

  it("#576 hides page-mutation buttons, disables form fields, and blocks shortcuts/actions in readOnly mode", async () => {
    const { actions, mergeDocument, runPageMutation, applyRedactions } = makeBaseActions({
      annotations: { annotations: [], permissions: { readOnly: true } },
    });
    await actions.mergeDocument(new Uint8Array([1]));
    await actions.runPageMutation(async () => {});
    actions.redactMatches();
    expect(mergeDocument).not.toHaveBeenCalled();
    expect(runPageMutation).not.toHaveBeenCalled();
    expect(applyRedactions).not.toHaveBeenCalled();

    const onUndo = vi.fn();
    const onDelete = vi.fn();
    dispatchViewerShortcut(
      { key: "z", ctrlKey: true },
      {
        hasDocument: true,
        canUndo: true,
        canRedo: true,
        hasSelectedAnnotation: true,
        signatureModalOpen: false,
        searchOpen: false,
        readOnly: true,
        hasActiveToolOrSelection: true,
        onOpenSearch: () => {},
        onUndo,
        onRedo: () => {},
        onDeleteSelected: onDelete,
        onCloseSignatureModal: () => {},
        onCloseSearch: () => {},
        onResetSelection: () => {},
      },
    );
    expect(onUndo).not.toHaveBeenCalled();

    const sidebarTpl = renderViewerSidebar({
      document: {
        title: "ro.pdf",
        mimeType: "application/pdf",
        pageCount: 2,
        pages: [
          { pageIndex: 0, width: 600, height: 800, rotation: 0 },
          { pageIndex: 1, width: 600, height: 800, rotation: 0 },
        ],
      },
      messages: enMessages.ui,
      currentPage: 1,
      activeTab: "thumbnails",
      readOnly: true,
      onSelectTab: () => {},
      onGoToPage: () => {},
      onRotatePage: () => {},
      onMovePage: () => {},
      onDeletePage: () => {},
      onExtractPage: () => {},
    });
    // Invoke Lit repeat() template function to inspect the rendered thumbnail HTML
    const listTpl = sidebarTpl.values.find(
      (v) => typeof v === "object" && v !== null && "strings" in v,
    ) as {
      values: Array<{ values: unknown[] }>;
    };
    const repeatArgs = listTpl.values[1].values as [
      Array<{ pageIndex: number }>,
      unknown,
      (p: { pageIndex: number }) => unknown,
    ];
    const thumbHtml = JSON.stringify(repeatArgs[2](repeatArgs[0][0]));
    expect(thumbHtml).not.toContain('data-page-action=\\"delete\\"');
    expect(thumbHtml).toContain("extract");

    const field: FormField = {
      name: "f1",
      type: "text",
      pageIndex: 0,
      annotIndex: 0,
      value: "hi",
      checked: false,
      options: [],
      readOnly: false,
      required: false,
      rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
    };
    const formHtml = JSON.stringify(renderFormLayer([field], 0, () => {}, true));
    expect(formHtml).toContain("true");
  });

  it("#577 scales freeText fontSize with zoom and #578 omits reply note icons from canvas layer", () => {
    const freeText: Annotation = {
      id: "ft-1",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.4, height: 0.1 },
      color: { r: 0, g: 0, b: 0, a: 255 },
      author: null,
      createdAt: null,
      kind: { type: "freeText", text: "Scaled", fontSize: 36 },
    };
    const reply: Annotation = {
      id: "rep-1",
      pageIndex: 0,
      rect: freeText.rect,
      color: { r: 255, g: 200, b: 0, a: 255 },
      author: "bob",
      createdAt: null,
      inReplyTo: "ft-1",
      kind: { type: "note", contents: "Reply" },
    };
    const tpl100 = renderAnnotationLayer({
      pageWidth: 612,
      pageHeight: 792,
      pageIndex: 0,
      annotations: [freeText, reply],
      selectedId: null,
      tool: "select",
      rotation: 0,
      zoom: 1,
      draft: null,
      onSelectAnnotation: () => {},
      onPointerStart: () => {},
      onPointerMove: () => {},
      onPointerEnd: () => {},
    });
    expect(renderedStyles(tpl100)).toMatchObject([{ "font-size": "36.00px" }]);
    expect(JSON.stringify(tpl100)).not.toContain("rep-1");

    const tpl300 = renderAnnotationLayer({
      pageWidth: 612,
      pageHeight: 792,
      pageIndex: 0,
      annotations: [freeText],
      selectedId: null,
      tool: "select",
      rotation: 0,
      zoom: 3,
      draft: null,
      onSelectAnnotation: () => {},
      onPointerStart: () => {},
      onPointerMove: () => {},
      onPointerEnd: () => {},
    });
    expect(renderedStyles(tpl300)).toMatchObject([{ "font-size": "108.00px" }]);
  });

  it("#582 creates underline and strikeOut on flat horizontal drags while ignoring tiny clicks", () => {
    const ctrl = new AnnotationController();
    ctrl.setTool("underline");
    ctrl.startDraft(0, { x: 0.1, y: 0.5 }, 0, "");
    ctrl.moveDraft({ x: 0.4, y: 0.502 }, 0);
    const underline = ctrl.finishDraft();
    expect(underline).not.toBeNull();
    expect(underline?.kind.type).toBe("underline");
    expect(underline?.rect.height).toBeCloseTo(0.018, 3);

    ctrl.setTool("strikeOut");
    ctrl.startDraft(0, { x: 0.1, y: 0.5 }, 0, "");
    ctrl.moveDraft({ x: 0.102, y: 0.501 }, 0);
    expect(ctrl.finishDraft()).toBeNull();
  });
});
