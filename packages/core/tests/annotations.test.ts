import { describe, expect, it, vi } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import { VellumEngine } from "../src/engine.js";
import type { DocumentAdapter } from "../src/types.js";
import { workspaceReplayOrder } from "../src/worker/annotation-history-journal.js";
import {
  addStoreAnnotation,
  clearStoreAnnotations,
  exportStoreXfdf,
  getStoreHistoryState,
  importStoreXfdf,
  listStoreAnnotations,
  redoStore,
  remapStoreAnnotationsForDeletePage,
  remapStoreAnnotationsForMovePage,
  removeStoreAnnotation,
  undoStore,
  updateStoreAnnotation,
} from "../src/worker/annotation-store-bridge.js";
import type { VellumCoreModule } from "../src/worker/pdfium-types.js";

function createMockCoreModule(): {
  core: VellumCoreModule;
  lastAddedJson: () => string;
} {
  const heap = new Uint8Array(64 * 1024);
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let nextPtr = 16;
  let storedItems: Record<string, unknown>[] = [];
  const undoStack: Record<string, unknown>[][] = [];
  const redoStack: Record<string, unknown>[][] = [];
  let addedJson = "";

  const writeStr = (str: string): number => {
    const bytes = encoder.encode(str);
    const ptr = nextPtr;
    heap.set(bytes, ptr);
    heap[ptr + bytes.byteLength] = 0;
    nextPtr += bytes.byteLength + 1;
    return ptr;
  };
  const readStr = (ptr: number): string => {
    let end = ptr;
    while (end < heap.length && heap[end] !== 0) {
      end++;
    }
    return decoder.decode(heap.subarray(ptr, end));
  };

  // biome-ignore-start lint/style/useNamingConvention: Mock matches external C ABI symbols
  const core: VellumCoreModule = {
    HEAPU8: heap,
    _malloc: (size: number) => {
      const ptr = nextPtr;
      nextPtr += size;
      return ptr;
    },
    _free: () => undefined,
    _vellum_rs_version: () => writeStr("0.1.0"),
    _vellum_rs_free_string: () => undefined,
    _vellum_rs_store_create: () => 2,
    _vellum_rs_store_destroy: () => undefined,
    _vellum_rs_store_add_json: (_store, jsonPtr) => {
      addedJson = readStr(jsonPtr);
      const parsed = JSON.parse(addedJson) as { id: string };
      if (!parsed.id) {
        return 0;
      }
      undoStack.push(structuredClone(storedItems));
      redoStack.length = 0;
      storedItems.push(parsed as Record<string, unknown>);
      return writeStr(parsed.id);
    },
    _vellum_rs_store_remove: (_store, idPtr) => {
      const id = readStr(idPtr);
      const before = storedItems.length;
      if (before === 0) {
        return 0;
      }
      const next = storedItems.filter((item) => item.id !== id);
      if (next.length === before) {
        return 0;
      }
      undoStack.push(structuredClone(storedItems));
      redoStack.length = 0;
      storedItems = next;
      return 1;
    },
    _vellum_rs_store_update_json: (_store, jsonPtr) => {
      const parsed = JSON.parse(readStr(jsonPtr)) as Record<string, unknown>;
      const idx = storedItems.findIndex((item) => item.id === parsed.id);
      if (idx < 0) {
        return 0;
      }
      undoStack.push(structuredClone(storedItems));
      redoStack.length = 0;
      storedItems[idx] = parsed;
      return 1;
    },
    _vellum_rs_store_clear: () => {
      if (storedItems.length === 0) {
        return 0;
      }
      undoStack.push(structuredClone(storedItems));
      redoStack.length = 0;
      storedItems = [];
      return 1;
    },
    _vellum_rs_store_undo: () => {
      const prev = undoStack.pop();
      if (!prev) {
        return 0;
      }
      redoStack.push(structuredClone(storedItems));
      storedItems = prev;
      return 1;
    },
    _vellum_rs_store_redo: () => {
      const next = redoStack.pop();
      if (!next) {
        return 0;
      }
      undoStack.push(structuredClone(storedItems));
      storedItems = next;
      return 1;
    },
    _vellum_rs_store_can_undo: () => (undoStack.length > 0 ? 1 : 0),
    _vellum_rs_store_can_redo: () => (redoStack.length > 0 ? 1 : 0),
    _vellum_rs_store_export_json: (handle) =>
      writeStr(JSON.stringify(handle === 2 ? [] : storedItems)),
    _vellum_rs_store_export_xfdf: () =>
      writeStr(`<xfdf><count>${storedItems.length}</count></xfdf>`),
    _vellum_rs_store_import_xfdf: (_store, xfdfPtr) => {
      const xml = readStr(xfdfPtr);
      return xml.includes("<xfdf") ? 1 : -1;
    },
    UTF8ToString: readStr,
  };
  // biome-ignore-end lint/style/useNamingConvention: Mock matches external C ABI symbols
  return { core, lastAddedJson: () => addedJson };
}

const sampleInk: Annotation = {
  id: "ink-1",
  pageIndex: 0,
  rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
  color: { r: 33, g: 150, b: 243, a: 255 },
  author: "김철수",
  createdAt: null,
  kind: {
    type: "ink",
    strokes: [
      [
        { x: 0.1, y: 0.2 },
        { x: 0.3, y: 0.25 },
      ],
    ],
    strokeWidth: 0.004,
  },
};

describe("AnnotationStoreBridge", () => {
  it("maps camelCase/snake_case fields and handles Korean UTF-8 CRUD/undo/redo/xfdf", () => {
    const { core, lastAddedJson } = createMockCoreModule();
    expect(getStoreHistoryState(core, 1)).toEqual({ canUndo: false, canRedo: false });

    const id = addStoreAnnotation(core, 1, sampleInk);
    expect(id).toBe("ink-1");
    expect(lastAddedJson()).toContain('"stroke_width":0.004');
    expect(lastAddedJson()).toContain('"김철수"');

    const listed = listStoreAnnotations(core, 1);
    expect(listed).toEqual([sampleInk]);
    expect(getStoreHistoryState(core, 1)).toEqual({ canUndo: true, canRedo: false });

    const updated: Annotation = {
      ...sampleInk,
      kind: { type: "rectangle", strokeWidth: 0.006, fill: { r: 255, g: 235, b: 59, a: 128 } },
    };
    expect(updateStoreAnnotation(core, 1, updated)).toBe(true);
    expect(listStoreAnnotations(core, 1)).toEqual([updated]);

    expect(undoStore(core, 1)).toBe(true);
    expect(listStoreAnnotations(core, 1)).toEqual([sampleInk]);
    expect(redoStore(core, 1)).toBe(true);
    expect(listStoreAnnotations(core, 1)).toEqual([updated]);

    const exportedXfdf = exportStoreXfdf(core, 1);
    expect(exportedXfdf).toContain('<square page="0" name="ink-1"');
    expect(exportedXfdf).toContain('rect="61.2000,554.4000,244.8000,633.6000"');
    expect(exportedXfdf).toContain('title="김철수"');
    expect(importStoreXfdf(core, 1, "<xfdf><annots/></xfdf>")).toBe(1);
    expect(removeStoreAnnotation(core, 1, "ink-1")).toBe(true);
    expect(clearStoreAnnotations(core, 1)).toBe(false);
  });

  it("never clears a legacy store on missing annotation exports", () => {
    const { core } = createMockCoreModule();
    addStoreAnnotation(core, 1, sampleInk);
    const clear = vi.spyOn(core, "_vellum_rs_store_clear");
    const destroy = vi.spyOn(core, "_vellum_rs_store_destroy");
    vi.spyOn(core, "_vellum_rs_store_export_json").mockReturnValueOnce(0);
    expect(() =>
      importStoreXfdf(core, 1, "<xfdf><annots/></xfdf>", [], { mode: "replace" }),
    ).toThrowError(expect.objectContaining({ code: "XFDF_IMPORT_FAILED" }));
    expect(clear).not.toHaveBeenCalled();
    expect(destroy).toHaveBeenCalledWith(2);
    expect(listStoreAnnotations(core, 1)).toEqual([sampleInk]);
  });

  it("remaps and removes annotation pageIndex on deletePage and movePage", () => {
    const { core } = createMockCoreModule();
    addStoreAnnotation(core, 1, { ...sampleInk, id: "on-a", pageIndex: 0 });
    addStoreAnnotation(core, 1, { ...sampleInk, id: "on-b", pageIndex: 1 });
    addStoreAnnotation(core, 1, { ...sampleInk, id: "on-c", pageIndex: 2 });

    remapStoreAnnotationsForDeletePage(core, 1, 0);
    expect(listStoreAnnotations(core, 1).map((a) => [a.id, a.pageIndex])).toEqual([
      ["on-b", 0],
      ["on-c", 1],
    ]);

    remapStoreAnnotationsForMovePage(core, 1, 1, 0);
    expect(listStoreAnnotations(core, 1).map((a) => [a.id, a.pageIndex])).toEqual([
      ["on-b", 1],
      ["on-c", 0],
    ]);
  });

  it("throws VellumError for rejected annotation JSON and invalid XFDF", () => {
    const { core } = createMockCoreModule();
    expect(() => addStoreAnnotation(core, 1, { ...sampleInk, id: "" })).toThrowError(
      expect.objectContaining({ code: "ANNOTATION_FAILED" }),
    );
    expect(() => importStoreXfdf(core, 1, "<invalid/>")).toThrowError(
      expect.objectContaining({ code: "XFDF_IMPORT_FAILED" }),
    );
  });
});

describe("VellumEngine annotation API", () => {
  it("guards unloaded state and delegates annotation methods to active adapter", async () => {
    const adapter: DocumentAdapter = {
      id: "annot-mock",
      canHandle: () => true,
      load: vi.fn(async () => ({
        title: "doc.pdf",
        mimeType: "application/pdf",
        pageCount: 1,
        pages: [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }],
        outline: [],
      })),
      renderPage: vi.fn(async () => undefined),
      addAnnotation: vi.fn(async (a) => a.id),
      listAnnotations: vi.fn(async () => [sampleInk]),
      undo: vi.fn(async () => true),
      redo: vi.fn(async () => false),
      getHistoryState: vi.fn(async () => ({ canUndo: true, canRedo: false })),
      exportXfdf: vi.fn(async () => "<xfdf/>"),
      importXfdf: vi.fn(async () => 1),
      dispose: vi.fn(),
    };

    const engine = new VellumEngine({ adapters: [adapter] });
    await expect(engine.addAnnotation(sampleInk)).rejects.toMatchObject({
      code: "DOCUMENT_NOT_LOADED",
    });

    await engine.load(new Uint8Array([1, 2, 3]));
    expect(await engine.addAnnotation(sampleInk)).toBe("ink-1");
    expect(await engine.listAnnotations()).toEqual([sampleInk]);
    expect(await engine.undo()).toBe(true);
    expect(await engine.redo()).toBe(false);
    expect(await engine.getHistoryState()).toEqual({ canUndo: true, canRedo: false });
    expect(await engine.exportXfdf()).toBe("<xfdf/>");
    expect(await engine.importXfdf("<xfdf/>")).toBe(1);

    const plainAdapter: DocumentAdapter = {
      id: "plain",
      canHandle: () => true,
      load: adapter.load,
      renderPage: adapter.renderPage,
      dispose: vi.fn(),
    };
    const plainEngine = new VellumEngine({ adapters: [plainAdapter] });
    await plainEngine.load(new Uint8Array([1, 2, 3]));
    expect(await plainEngine.listAnnotations()).toEqual([]);
    expect(await plainEngine.getHistoryState()).toEqual({ canUndo: false, canRedo: false });
    await expect(plainEngine.addAnnotation(sampleInk)).rejects.toMatchObject({
      code: "ANNOTATION_FAILED",
    });
  });
});

it("orders only workspace copies by applied edits without moving new parents behind replies", () => {
  const parent = { ...sampleInk, id: "parent" };
  const child = { ...sampleInk, id: "child" };
  const edited = { ...sampleInk, author: "edited" };
  const list = [edited, parent, child];
  const order = workspaceReplayOrder(list, {
    base: [sampleInk],
    undo: [
      { type: "add", annotation: parent },
      { type: "add", annotation: child },
      { type: "update", previous: sampleInk, next: edited },
      { type: "update", previous: parent, next: { ...parent, author: "new" } },
    ],
    redo: [{ type: "remove", removed: [child] }],
  });
  expect(order).toEqual([parent, child, edited]);
  expect(list).toEqual([edited, parent, child]);
});

it("keeps a status change before a later reply even when the store lists the reply first", () => {
  const reply = { ...sampleInk, id: "reply" };
  const updated = { ...sampleInk, author: "updated" };
  expect(
    workspaceReplayOrder([reply, updated], {
      base: [sampleInk],
      undo: [
        { type: "update", previous: sampleInk, next: updated },
        { type: "add", annotation: reply },
      ],
      redo: [{ type: "update", previous: updated, next: sampleInk }],
    }),
  ).toEqual([updated, reply]);
});
