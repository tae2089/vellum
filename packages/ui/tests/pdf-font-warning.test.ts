import {
  type DocumentAdapter,
  getMessages,
  VellumEngine,
  type VellumLocale,
} from "@vellum-sdk/core";
import { nothing } from "lit";
import { isTemplateResult } from "lit/directive-helpers.js";
import { describe, expect, it, vi } from "vitest";
import { renderDocumentWarningsBanner } from "../src/components/warning-banner.js";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import { SearchController } from "../src/controllers/search-controller.js";
import {
  createHostShellActions,
  type ViewerHostDelegates,
} from "../src/controllers/viewer-host-actions.js";
import { loadViewerDocument, resetViewerCaches } from "../src/controllers/viewer-lifecycle.js";
import { ViewportRenderController } from "../src/controllers/viewport-render-controller.js";

const fontWarning = (name: string) =>
  `No substitute is available for the PDF font “${name}”. Some text may be missing.`;

function values(value: unknown): unknown[] {
  if (isTemplateResult(value)) return value.values.flatMap(values);
  if (Array.isArray(value)) return value.flatMap(values);
  return [value];
}

function fixture() {
  let warnings: string[] | undefined;
  const adapter: DocumentAdapter = {
    id: "fixture",
    canHandle: () => true,
    load: async () => ({
      title: "sample.pdf",
      mimeType: "application/pdf",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: 32, height: 32, rotation: 0 }],
      outline: [],
      warnings,
    }),
    renderPage: vi.fn(),
    dispose: vi.fn(),
  };
  const engine = new VellumEngine({ adapters: [adapter] });
  const renderer = new ViewportRenderController();
  vi.spyOn(renderer, "renderThumbnails").mockResolvedValue(undefined);
  const search = new SearchController();
  const annotations = new AnnotationController();
  const state = { warningsDismissed: false, warningsExpanded: false };
  const patch = (changes: Record<string, unknown>) => Object.assign(state, changes);
  const actions = createHostShellActions({
    patch,
    getWarningsExpanded: () => state.warningsExpanded,
    annotations,
    search,
    renderer,
  } as unknown as ViewerHostDelegates);
  let epoch = 0;
  const open = (next?: string[]) => {
    warnings = next;
    epoch++;
    return loadViewerDocument(
      {
        engine,
        renderer,
        annotations,
        patch,
        renderRoot: {} as DocumentFragment,
        locale: "en",
        getEpoch: () => epoch,
        isCurrentEpoch: (id) => id === epoch,
        getViewerState: engine.getState,
        updateComplete: Promise.resolve(true),
        resetCaches: () => resetViewerCaches(renderer, search, annotations, patch),
        setupObserver: vi.fn(),
        emitDocumentLoad: vi.fn(),
        emitError: vi.fn(),
        requestUpdate: vi.fn(),
      },
      new Uint8Array([1]),
    );
  };
  const render = (locale: VellumLocale) =>
    renderDocumentWarningsBanner({
      messages: getMessages(locale).ui,
      warnings: engine.getState().document?.warnings,
      expanded: state.warningsExpanded,
      dismissed: state.warningsDismissed,
      onToggleExpand: actions.onToggleWarnings,
      onDismiss: actions.onDismissWarnings,
    });
  return { open, render, actions };
}

describe("PDF font notice in the viewer (#1150)", () => {
  it("shows a missing font immediately, then translates the full list without changing the document", async () => {
    const { open, render, actions } = fixture();
    const a = fontWarning("Gothic A");
    const b = fontWarning("명조 B");
    const original = ["Other warning", a, b];
    await expect(open(original)).resolves.toBe(true);
    const collapsed = values(render("en"));
    expect(collapsed).toContain(a);
    expect(collapsed).not.toContain(b);
    expect(collapsed).toContain(actions.onToggleWarnings);
    expect(collapsed).toContain(actions.onDismissWarnings);
    expect(values(render("ko"))).toContainEqual(expect.stringContaining("“Gothic A”의 대체 글꼴"));
    actions.onToggleWarnings();
    const expanded = values(render("ko"));
    expect(expanded).toContain("Other warning");
    expect(expanded).toContainEqual(expect.stringContaining("“명조 B”의 대체 글꼴"));
    expect(expanded).not.toContain(a);
    expect(values(render("en")).filter((item) => item === a)).toHaveLength(1);
    expect(original).toEqual(["Other warning", a, b]);
  });

  it("resets dismissal and expansion on replacement and removes the warning after a successful retry", async () => {
    const { open, render, actions } = fixture();
    const a = fontWarning("Gothic A");
    const b = fontWarning("Gothic B");
    await open([a]);
    actions.onToggleWarnings();
    actions.onDismissWarnings();
    expect(render("en")).toBe(nothing);
    await open([b]);
    const second = values(render("en"));
    expect(second).not.toContain(a);
    expect(second).toContain(b);
    expect(second).toContain(getMessages("en").ui.documentWarningsShow);
    actions.onDismissWarnings();
    await open([b]);
    expect(values(render("en"))).toContain(b);
    await open();
    expect(render("en")).toBe(nothing);
  });
});
