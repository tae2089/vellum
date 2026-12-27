import { describe, expect, it, vi } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import { VellumEngine } from "../src/engine.js";
import { VellumError } from "../src/errors.js";
import type { DocumentAdapter, PageInfo } from "../src/types.js";
import {
  exportStoreXfdf,
  importStoreXfdfWithReport,
} from "../src/worker/annotation-store-bridge.js";
import { serializeAnnotationsToPdfXfdf } from "../src/worker/annotation-store-xfdf.js";
import type { VellumCoreModule } from "../src/worker/pdfium-types.js";

const LETTER_PAGE: PageInfo = { index: 0, width: 612, height: 792, rotation: 0 };

// biome-ignore-start lint/style/useNamingConvention: External Rust Emscripten C ABI symbols
function makeMockHeap(outputText: string, returnPtr = 32) {
  let nextPtr = 64;
  return {
    HEAPU8: new Uint8Array(4096),
    _malloc: (size: number) => {
      const p = nextPtr;
      nextPtr += Math.max(8, size);
      return p;
    },
    _free: vi.fn(),
    _vellum_rs_free_string: vi.fn(),
    UTF8ToString: (ptr: number) => (ptr === returnPtr ? outputText : ""),
  };
}
// biome-ignore-end lint/style/useNamingConvention: External Rust Emscripten C ABI symbols

describe("Phase 89-1 XFDF roundtrip & error handling", () => {
  it("#1283 strips illegal XML control chars and serializes #1428 styles in TS serializer", () => {
    const annots: Annotation[] = [
      {
        id: "n1",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
        color: { r: 255, g: 235, b: 59, a: 255 },
        author: "Kim\u0000\u0007",
        createdAt: null,
        kind: { type: "note", contents: "ok\u000b\u001f\t\nfine" },
      },
      {
        id: "r1",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.3, width: 0.2, height: 0.1 },
        color: { r: 0, g: 0, b: 0, a: 255 },
        author: null,
        createdAt: null,
        kind: {
          type: "rectangle",
          strokeWidth: 0.004,
          fill: { r: 255, g: 235, b: 59, a: 50 },
        },
      },
      {
        id: "ft1",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.5, width: 0.3, height: 0.1 },
        color: { r: 0, g: 0, b: 255, a: 255 },
        author: null,
        createdAt: null,
        kind: { type: "freeText", text: "Blue 18pt", fontSize: 18 },
      },
      {
        id: "ln-plain",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.7, width: 0.2, height: 0.05 },
        color: { r: 0, g: 0, b: 0, a: 255 },
        author: null,
        createdAt: null,
        kind: {
          type: "arrow",
          start: { x: 0.1, y: 0.7 },
          end: { x: 0.3, y: 0.75 },
          strokeWidth: 0.003,
          head: "None",
          tail: "None",
        },
      },
      {
        id: "ln-start",
        pageIndex: 0,
        rect: { x: 0.4, y: 0.7, width: 0.2, height: 0.05 },
        color: { r: 0, g: 0, b: 0, a: 255 },
        author: null,
        createdAt: null,
        kind: {
          type: "arrow",
          start: { x: 0.4, y: 0.7 },
          end: { x: 0.6, y: 0.75 },
          strokeWidth: 0.003,
          head: "OpenArrow",
          tail: "None",
        },
      },
    ];
    const xml = serializeAnnotationsToPdfXfdf(annots, [LETTER_PAGE]);
    expect(xml).toContain('title="Kim"');
    expect(xml).toContain("<contents>ok\t\nfine</contents>");
    for (const ch of ["\u0000", "\u0007", "\u000b", "\u001f"]) {
      expect(xml.includes(ch)).toBe(false);
    }
    expect(xml).toContain('interior-opacity="0.1961"');
    expect(xml).toContain('defaultappearance="0.0000 0.0000 1.0000 rg /Helv 18.00 Tf"');
    expect(xml).toContain('defaultstyle="font: Helvetica,sans-serif 18.00pt; color:#0000FF"');
    expect(xml).toContain('name="ln-plain"');
    expect(xml).toContain('head="None" tail="None"');
    expect(xml).toContain('head="OpenArrow" tail="None"');
  });

  it("#1283 throws VellumError when exportStoreXfdf receives null ptr or empty output", () => {
    // biome-ignore-start lint/style/useNamingConvention: External Rust Emscripten C ABI symbols
    const nullCore = {
      ...makeMockHeap(""),
      _vellum_rs_store_export_xfdf_with_page_sizes: () => 0,
    } as unknown as VellumCoreModule;
    expect(() => exportStoreXfdf(nullCore, 1, [LETTER_PAGE])).toThrow(VellumError);

    const emptyCore = {
      ...makeMockHeap("   "),
      _vellum_rs_store_export_xfdf_with_page_sizes: () => 32,
    } as unknown as VellumCoreModule;
    expect(() => exportStoreXfdf(emptyCore, 1, [LETTER_PAGE])).toThrow(VellumError);
    // biome-ignore-end lint/style/useNamingConvention: External Rust Emscripten C ABI symbols
  });

  it("#1283 VellumEngine.exportXfdf throws VellumError if empty with existing annotations or adapter throws", async () => {
    const engine = new VellumEngine();
    const adapter: DocumentAdapter = {
      id: "mock-xfdf",
      canHandle: () => true,
      load: async () => ({
        pageCount: 1,
        pages: [LETTER_PAGE],
        outline: [],
        format: "pdf",
      }),
      renderPage: async () => {},
      exportXfdf: async () => "",
      listAnnotations: async () => [
        {
          id: "n1",
          pageIndex: 0,
          rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
          color: { r: 255, g: 235, b: 59, a: 255 },
          author: null,
          createdAt: null,
          kind: { type: "note", contents: "existing" },
        },
      ],
      dispose: () => {},
    };
    engine.registerAdapter(adapter);
    await engine.load(new Uint8Array([37, 80, 68, 70]));
    await expect(engine.exportXfdf()).rejects.toMatchObject({ code: "ANNOTATION_FAILED" });

    adapter.exportXfdf = async () => {
      throw new Error("boom");
    };
    await expect(engine.exportXfdf()).rejects.toMatchObject({ code: "ANNOTATION_FAILED" });
  });

  it("#1279/#1429/#1545 importStoreXfdfWithReport parses WASM JSON report and surfaces errors", () => {
    const reportJson = JSON.stringify({
      ok: true,
      count: 1,
      invalidDateCount: 2,
      droppedContentsCount: 1,
      unsupportedTypes: { circle: 2, squiggly: 1 },
      skipped: [{ tag: "text", reason: "page index 9 is out of range (document has 2 pages)" }],
      warnings: [{ tag: "highlight", reason: "dropped <contents> text on <highlight>" }],
    });
    // biome-ignore-start lint/style/useNamingConvention: External Rust Emscripten C ABI symbols
    const core = {
      ...makeMockHeap(reportJson),
      _vellum_rs_store_import_xfdf_report_json: vi.fn(() => 32),
    } as unknown as VellumCoreModule;

    const res = importStoreXfdfWithReport(core, 1, "<xfdf><annots/></xfdf>", [
      LETTER_PAGE,
      { ...LETTER_PAGE, index: 1 },
    ]);
    expect(res.count).toBe(1);
    expect(res.invalidDateCount).toBe(2);
    expect(res.droppedContentsCount).toBe(1);
    expect(res.unsupportedTypes).toEqual({ circle: 2, squiggly: 1 });
    expect(res.skipped).toHaveLength(1);
    expect(res.warnings).toHaveLength(1);

    const failCore = {
      ...makeMockHeap(JSON.stringify({ ok: false, count: 0, error: "missing <xfdf>" })),
      _vellum_rs_store_import_xfdf_report_json: vi.fn(() => 32),
    } as unknown as VellumCoreModule;
    expect(() => importStoreXfdfWithReport(failCore, 1, "<bad/>", [LETTER_PAGE])).toThrow(
      VellumError,
    );
    // biome-ignore-end lint/style/useNamingConvention: External Rust Emscripten C ABI symbols
  });
});
