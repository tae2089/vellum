import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { VellumWorkspaceElement } from "../src/components/vellum-workspace.js";

function flushAsync() {
  return new Promise((r) => setTimeout(r, 15));
}

function createWorkspaceHarness(options: {
  mimeType: string;
  saveImpl: () => Promise<Uint8Array>;
  initialFile?: File;
}) {
  const ws = new VellumWorkspaceElement();
  const loadedSources: unknown[] = [];
  const cleared = vi.fn();
  let lastSource: unknown = options.initialFile ?? null;
  let loaded = true;

  let request = 1;
  const mockViewer = {
    getLoadEpoch: () => request,
    getEngine: () => ({
      getState: () => ({
        loaded,
        document: loaded ? { mimeType: options.mimeType, title: "doc", pageCount: 1 } : null,
      }),
    }),
    getLastLoadedSource: () => lastSource,
    saveDocument: vi.fn(options.saveImpl),
    loadDocument: vi.fn(async (src: unknown) => {
      request++;
      loadedSources.push(src);
      lastSource = src;
      loaded = true;
    }),
    clearDocument: () => {
      request++;
      cleared();
      loaded = false;
      lastSource = null;
    },
  };

  Object.defineProperty(ws, "updateComplete", { get: () => Promise.resolve(true) });
  Object.defineProperty(ws, "requestUpdate", { value: () => {} });
  Object.defineProperty(ws, "renderRoot", {
    get: () => ({
      querySelector: (sel: string) => (sel.includes('data-pane="primary"') ? mockViewer : null),
    }),
  });

  ws["onPrimaryLoad"]({ currentTarget: mockViewer } as unknown as Event);
  return { ws, mockViewer, loadedSources, cleared };
}

describe("Batch 7b workspace tab regressions (#460, #461)", () => {
  it("#460 preserves original DOCX ZIP file bytes instead of overwriting with PDF export", async () => {
    const docxBytes = new Uint8Array(
      fs.readFileSync(path.resolve(process.cwd(), "tests/fixtures/rich-korean-sample.docx")),
    );
    const docxFile = new File([docxBytes], "rich-korean-sample.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    const fakePdfExport = new TextEncoder().encode("%PDF-1.7\n%%EOF\n");
    const { ws, mockViewer, loadedSources } = createWorkspaceHarness({
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      saveImpl: async () => fakePdfExport,
      initialFile: docxFile,
    });

    const firstId = ws.getActiveTabId();
    ws.addTab("Empty");
    await flushAsync();
    expect(mockViewer.saveDocument).not.toHaveBeenCalled();

    ws.selectTab(firstId);
    await flushAsync();

    const restored = loadedSources.at(-1) as File;
    expect(restored).toBeInstanceOf(File);
    expect(restored.name).toBe("rich-korean-sample.docx");
    const head = new Uint8Array(await restored.arrayBuffer()).subarray(0, 4);
    expect(Array.from(head)).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });

  it("#461 loads newly added URL tab once save capture completes", async () => {
    let resolveSave!: (b: Uint8Array) => void;
    const savePromise = new Promise<Uint8Array>((res) => {
      resolveSave = res;
    });
    const { ws, loadedSources } = createWorkspaceHarness({
      mimeType: "application/pdf",
      saveImpl: () => savePromise,
      initialFile: new File([new Uint8Array([1, 2, 3])], "a.pdf", { type: "application/pdf" }),
    });

    ws.addTab("B", "/B.pdf");
    ws.render();
    expect(loadedSources).toEqual([]);

    resolveSave(new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    await flushAsync();
    expect(loadedSources).toEqual(["/B.pdf"]);
  });
});
