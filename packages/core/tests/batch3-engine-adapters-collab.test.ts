import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { LazyDocumentAdapter } from "../src/adapters/lazy-adapter.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import { AnnotationCollabBridge, type AnnotationSyncEvent } from "../src/collaboration.js";
import { createDefaultAdapters } from "../src/default-adapters.js";
import { resolveDocumentSource } from "../src/document-loader.js";
import { VellumEngine } from "../src/engine.js";
import { findMatchingAdapter } from "../src/engine-state.js";
import type { DocumentAdapter, DocumentInfo } from "../src/types.js";

const FAKE_INFO: DocumentInfo = {
  title: "Test",
  mimeType: "application/pdf",
  pageCount: 2,
  pages: [
    { pageIndex: 0, width: 100, height: 100, rotation: 0 },
    { pageIndex: 1, width: 100, height: 100, rotation: 0 },
  ],
  outline: [],
};

function makeStubAdapter(extra?: Partial<DocumentAdapter>): DocumentAdapter {
  return {
    id: "stub",
    canHandle: () => true,
    load: async () => FAKE_INFO,
    renderPage: async () => {},
    dispose: vi.fn(),
    saveDocument: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46]),
    ...extra,
  };
}

describe("Batch 3: Engine, LazyDocumentAdapter, Default Routing & Collaboration", () => {
  it("#421 closes active document on clear() so subsequent operations throw DOCUMENT_NOT_LOADED", async () => {
    const dispose = vi.fn();
    const adapter = makeStubAdapter({
      dispose,
      search: async (q) => ({ query: q, matches: [{ pageIndex: 0, rects: [] }] }),
    });
    const engine = new VellumEngine({ adapters: [adapter] });
    await engine.load(new Uint8Array([1, 2, 3]));
    expect(await engine.saveDocument()).toHaveLength(4);

    engine.clear();
    expect(dispose).toHaveBeenCalledTimes(1);
    await expect(engine.saveDocument()).rejects.toMatchObject({ code: "DOCUMENT_NOT_LOADED" });
    await expect(engine.search("hello")).rejects.toMatchObject({ code: "DOCUMENT_NOT_LOADED" });
    await expect(engine.getPageText(0)).rejects.toMatchObject({ code: "DOCUMENT_NOT_LOADED" });
  });

  it("#426 retries LazyDocumentAdapter after transient load failure and disposes late adapter on dispose()", async () => {
    let attempts = 0;
    const inner = makeStubAdapter();
    const lazy = new LazyDocumentAdapter({
      id: "retry-test",
      match: () => true,
      loadAdapter: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("network blip");
        return inner;
      },
    });
    const src = { bytes: new Uint8Array([1]), mimeType: "application/pdf", fileName: "a.pdf" };
    await expect(lazy.load(src, { assetsPath: "/" })).rejects.toThrow(/network blip/);
    const info = await lazy.load(src, { assetsPath: "/" });
    expect(info.pageCount).toBe(2);
    expect(attempts).toBe(2);

    // Late resolve after dispose()
    let resolveLate!: (a: DocumentAdapter) => void;
    const lateAdapter = makeStubAdapter();
    const lazy2 = new LazyDocumentAdapter({
      id: "late-dispose",
      match: () => true,
      loadAdapter: () =>
        new Promise<DocumentAdapter>((res) => {
          resolveLate = res;
        }),
    });
    const loadPromise = lazy2.load(src, { assetsPath: "/" });
    lazy2.dispose();
    resolveLate(lateAdapter);
    await expect(loadPromise).rejects.toMatchObject({ code: "DOCUMENT_OPEN_FAILED" });
    expect(lateAdapter.dispose).toHaveBeenCalledTimes(1);
    expect(lazy2.getLoadedAdapter()).toBeNull();
  });

  it("#432 routes nameless Outlook MSG Blob with CFBF magic to email adapter, keeping HWP routing intact", async () => {
    const cfbf = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0);
    const adapters = createDefaultAdapters();

    const msgBlob = new Blob([cfbf], { type: "application/vnd.ms-outlook" });
    const msgSrc = await resolveDocumentSource(msgBlob);
    expect(findMatchingAdapter(adapters, msgSrc).id).toBe("email");

    const msgFile = new File([cfbf], "a.msg", { type: "application/vnd.ms-outlook" });
    const msgFileSrc = await resolveDocumentSource(msgFile);
    expect(findMatchingAdapter(adapters, msgFileSrc).id).toBe("email");

    const hwpFile = new File([cfbf], "doc.hwp", { type: "application/x-hwp" });
    const hwpSrc = await resolveDocumentSource(hwpFile);
    expect(findMatchingAdapter(adapters, hwpSrc).id).toBe("hwp-wasm");
  });

  it("#434 delegates getFormFields, getPageLinks, and custom validateCompliance through LazyDocumentAdapter", async () => {
    const customCompliance = vi.fn(async () => ({
      isPdfaCompliant: true,
      isPdfuaCompliant: true,
      pdfaVersion: "2B" as const,
      hasXmpMetadata: true,
      hasOutputIntents: true,
      isMarked: true,
      hasDocumentLang: true,
      hasTitle: true,
      issues: [],
    }));
    const directInner = makeStubAdapter({
      getFormFields: async () => [
        {
          pageIndex: 0,
          annotIndex: 0,
          name: "address",
          type: "text",
          value: "",
          rect: { left: 0, top: 0, width: 0.2, height: 0.05 },
        },
      ],
      getPageLinks: async () => [
        {
          uri: "https://example.com",
          rect: { left: 0, top: 0, width: 0.1, height: 0.05 },
        },
      ],
      validateCompliance: customCompliance,
    });
    const lazyInner = new LazyDocumentAdapter({
      id: "wrapped-stub",
      match: () => true,
      loadAdapter: async () => directInner,
    });

    const directEngine = new VellumEngine({ adapters: [directInner] });
    const lazyEngine = new VellumEngine({ adapters: [lazyInner] });
    await directEngine.load(new Uint8Array([1]));
    await lazyEngine.load(new Uint8Array([1]));

    expect(await lazyEngine.getFormFields(0)).toEqual(await directEngine.getFormFields(0));
    expect(await lazyEngine.getPageLinks(0)).toEqual(await directEngine.getPageLinks(0));
    expect(await lazyEngine.validateCompliance()).toEqual(await directEngine.validateCompliance());
    expect(customCompliance).toHaveBeenCalledTimes(2);
  });

  it("#435 matches error codes and return values for unsupported XLSX ops via direct vs default lazy adapters", async () => {
    const xlsxPath = path.resolve(process.cwd(), "tests/fixtures/korean-sample.xlsx");
    const xlsxBytes = new Uint8Array(fs.readFileSync(xlsxPath));
    const file = new File([xlsxBytes], "korean-sample.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });

    const direct = new VellumEngine({ adapters: [new XlsxDocumentAdapter()] });
    const lazy = new VellumEngine();
    await direct.load(file);
    await lazy.load(file);

    const annot = {
      id: "a1",
      pageIndex: 0,
      type: "highlight" as const,
      color: "#fde047",
      opacity: 0.4,
      rects: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.05 }],
      createdAt: "2026-01-01T00:00:00Z",
    };

    await expect(lazy.addAnnotation(annot)).rejects.toMatchObject({ code: "ANNOTATION_FAILED" });
    await expect(direct.addAnnotation(annot)).rejects.toMatchObject({ code: "ANNOTATION_FAILED" });
    await expect(lazy.removeAnnotation("a1")).rejects.toMatchObject({ code: "ANNOTATION_FAILED" });
    await expect(lazy.clearAnnotations()).rejects.toMatchObject({ code: "ANNOTATION_FAILED" });
    expect(await lazy.exportXfdf()).toBe(await direct.exportXfdf());
    expect(await lazy.exportXfdf()).toBe("");
    await expect(lazy.importXfdf("<xfdf/>")).rejects.toMatchObject({ code: "XFDF_IMPORT_FAILED" });
    await expect(direct.importXfdf("<xfdf/>")).rejects.toMatchObject({
      code: "XFDF_IMPORT_FAILED",
    });
  });

  it("#443 queues local broadcast during overlapping remote applyRemote() calls without echoing remote edits", async () => {
    const sent: AnnotationSyncEvent[] = [];
    let finishFirst!: () => void;
    let finishSecond!: () => void;
    let importCall = 0;

    const target = {
      exportXfdf: async () => "<xfdf>mine</xfdf>",
      importXfdf: () => {
        importCall += 1;
        return new Promise<number>((res) => {
          if (importCall === 1) finishFirst = () => res(1);
          else finishSecond = () => res(1);
        });
      },
    };
    const transport = {
      send: (ev: AnnotationSyncEvent) => sent.push(ev),
      onReceive: () => () => {},
    };
    const bridge = new AnnotationCollabBridge(target, transport, { author: "alice" });
    const ev: AnnotationSyncEvent = {
      type: "add",
      annotationId: "remote-1",
      xfdf: "<xfdf>remote</xfdf>",
      author: "bob",
      timestamp: "2026-01-01T00:00:00Z",
    };

    const p1 = bridge.applyRemote(ev);
    const p2 = bridge.applyRemote(ev);
    await bridge.broadcast("add", "mine");
    expect(sent).toHaveLength(0);

    finishFirst();
    await p1;
    // Second remote apply still active -> still queued
    expect(sent).toHaveLength(0);

    finishSecond();
    await p2;
    expect(sent).toHaveLength(1);
    expect(sent[0]?.annotationId).toBe("mine");
    bridge.dispose();
  });
});
