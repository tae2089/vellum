import { type DocumentInfo, enMessages } from "@vellum-sdk/core";
import { nothing } from "lit";
import { describe, expect, it, vi } from "vitest";
import { renderViewerSidebar } from "../src/components/viewer-sidebar.js";
import { buildSavedFileName, runPdfSave } from "../src/controllers/document-io.js";

function unwrapDirective(value: unknown): unknown[] | null {
  if (value && typeof value === "object" && "values" in value && !("strings" in value)) {
    const dir = value as { values: unknown[] };
    if (Array.isArray(dir.values) && dir.values.length >= 3) {
      const [items, , templateFn] = dir.values;
      if (Array.isArray(items) && typeof templateFn === "function") {
        return items.map((item, idx) =>
          (templateFn as (x: unknown, i: number) => unknown)(item, idx),
        );
      }
    }
  }
  return null;
}

function asChildren(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  return unwrapDirective(value);
}

function collectTemplates(value: unknown, out: string[] = []): string[] {
  if (!value || value === nothing) return out;
  const children = asChildren(value);
  if (children) {
    for (const item of children) collectTemplates(item, out);
    return out;
  }
  if (typeof value === "object" && "strings" in value && "values" in value) {
    const tpl = value as { strings: TemplateStringsArray; values: unknown[] };
    out.push(tpl.strings.join("__SLOT__"));
    for (const nested of tpl.values) collectTemplates(nested, out);
  }
  return out;
}

function findDisabledFlags(
  value: unknown,
  out: Record<string, boolean> = {},
): Record<string, boolean> {
  if (!value || value === nothing) return out;
  const children = asChildren(value);
  if (children) {
    for (const item of children) findDisabledFlags(item, out);
    return out;
  }
  if (typeof value === "object" && "strings" in value && "values" in value) {
    const tpl = value as { strings: TemplateStringsArray; values: unknown[] };
    let currentAction: string | null = null;
    for (let i = 0; i < tpl.values.length; i++) {
      const segment = tpl.strings[i] ?? "";
      const actionMatch = segment.match(/data-page-action="([^"]+)"/);
      if (actionMatch) currentAction = actionMatch[1];
      if (currentAction && /\?disabled=$/.test(segment) && typeof tpl.values[i] === "boolean") {
        out[currentAction] = tpl.values[i] as boolean;
        currentAction = null;
      }
      findDisabledFlags(tpl.values[i], out);
    }
  }
  return out;
}

describe("document-io helpers", () => {
  it.each([true, false])(
    "keeps the generic suggestion across a policy change from %s",
    async (enabled) => {
      const anchor = { download: "", click: vi.fn() };
      vi.stubGlobal("document", { createElement: () => anchor });
      try {
        const host = Object.assign(new EventTarget(), { genericDownloadNames: enabled });
        const getViewerState = vi.fn(() => ({ document: { title: "Review.pdf" } }));
        const bytes = new Uint8Array([10, 20]);
        const onError = vi.fn();
        const saved = vi.fn((event: Event) => {
          host.genericDownloadNames = !enabled;
          expect((event as CustomEvent).detail).toEqual({ bytes });
        });
        host.addEventListener("vellum-pdf-save", saved);
        await runPdfSave({ host, getViewerState }, async () => bytes, { pageIndex: 42 }, onError);
        expect(getViewerState).toHaveBeenCalledTimes(enabled ? 0 : 1);
        expect(onError).not.toHaveBeenCalled();
        expect(saved).toHaveBeenCalledTimes(1);
        expect(anchor.download).toBe("extracted.pdf");
        expect(anchor.click).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it.each([115, 120, 160])(
    "keeps long-title PDF download suffixes at length %i (#4190)",
    async (length) => {
      const suggestions: string[] = [];
      const anchor = { download: "", click: vi.fn(() => suggestions.push(anchor.download)) };
      vi.stubGlobal("document", { createElement: () => anchor });
      try {
        const host = new EventTarget();
        const title = `${"A".repeat(length)}.pdf`;
        const ctx = { host, getViewerState: () => ({ document: { title } }) };
        const load = async () => new Uint8Array([10, 20]);
        const onError = vi.fn();
        await runPdfSave(ctx, load, "edited", onError);
        await runPdfSave(ctx, load, { pageIndex: 0 }, onError);
        await runPdfSave(ctx, load, { pageIndex: 12 }, onError);
        expect(onError).not.toHaveBeenCalled();
        expect(suggestions).toHaveLength(3);
        expect(suggestions[0]).toMatch(/-edited\.pdf$/);
        expect(suggestions[1]).toMatch(/-p1-edited\.pdf$/);
        expect(suggestions[2]).toMatch(/-p13-edited\.pdf$/);
        expect(suggestions.every((name) => name.length <= 120)).toBe(true);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("builds edited PDF file names cleanly", () => {
    expect(buildSavedFileName("contract.pdf")).toBe("contract-edited.pdf");
    expect(buildSavedFileName("REPORT.PDF")).toBe("REPORT-edited.pdf");
    expect(buildSavedFileName("notes")).toBe("notes-edited.pdf");
    expect(buildSavedFileName("  ")).toBe("document-edited.pdf");
    expect(buildSavedFileName(undefined)).toBe("document-edited.pdf");
  });
});

describe("renderViewerSidebar page actions", () => {
  const baseProps = {
    messages: enMessages.ui,
    currentPage: 1,
    activeTab: "thumbnails" as const,
    onSelectTab: vi.fn(),
    onGoToPage: vi.fn(),
    onRotatePage: vi.fn(),
    onMovePage: vi.fn(),
    onDeletePage: vi.fn(),
  };

  it("renders thumbnail page action controls for PDF documents", () => {
    const pdfDoc: DocumentInfo = {
      title: "sample.pdf",
      mimeType: "application/pdf",
      pageCount: 2,
      pages: [
        { pageIndex: 0, width: 600, height: 800, rotation: 0 },
        { pageIndex: 1, width: 600, height: 800, rotation: 0 },
      ],
      outline: [],
    };
    const rendered = renderViewerSidebar({ ...baseProps, document: pdfDoc });
    const joined = collectTemplates(rendered).join("\n");
    expect(joined).toContain('data-page-action="move-up"');
    expect(joined).toContain('data-page-action="move-down"');
    expect(joined).toContain('data-page-action="rotate"');
    expect(joined).toContain('data-page-action="delete"');
  });

  it("sets disabled states correctly for single-page PDF and hides controls for images", () => {
    const singlePagePdf: DocumentInfo = {
      title: "one.pdf",
      mimeType: "application/pdf",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }],
      outline: [],
    };
    const renderedPdf = renderViewerSidebar({ ...baseProps, document: singlePagePdf });
    const flags = findDisabledFlags(renderedPdf);
    expect(flags["move-up"]).toBe(true);
    expect(flags["move-down"]).toBe(true);
    expect(flags.delete).toBe(true);

    const imageDoc: DocumentInfo = { ...singlePagePdf, title: "a.png", mimeType: "image/png" };
    const joinedImg = collectTemplates(
      renderViewerSidebar({ ...baseProps, document: imageDoc }),
    ).join("\n");
    expect(joinedImg).not.toContain("thumb-actions");
  });
});
