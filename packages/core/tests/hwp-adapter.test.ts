import { describe, expect, it, vi } from "vitest";
import { HwpWasmDocumentAdapter, type HwpWorkerClientLike } from "../src/adapters/hwp-adapter.js";
import { documentWarnings } from "../src/document-warnings.js";
import { VellumEngine } from "../src/engine.js";
import { WebFontLoader } from "../src/fonts/font-loader.js";
import { FontScope } from "../src/fonts/font-scope.js";
import { getMessages } from "../src/i18n.js";
import type { DocumentInfo } from "../src/types.js";

function createMockClient(): HwpWorkerClientLike {
  const doc: DocumentInfo = {
    title: "sample.hwp",
    mimeType: "application/x-hwp",
    pageCount: 1,
    pages: [{ pageIndex: 0, width: 793.7, height: 1122.5, rotation: 0 }],
    outline: [],
  };
  return {
    init: vi.fn().mockResolvedValue("rhwp-wasm"),
    open: vi.fn().mockResolvedValue(doc),
    renderPageSvg: vi.fn().mockResolvedValue('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
    getPageText: vi.fn().mockResolvedValue({
      pageIndex: 0,
      pageWidth: 793.7,
      pageHeight: 1122.5,
      fullText: "한글 테스트",
      spans: [],
    }),
    search: vi.fn().mockResolvedValue({ query: "한글", matches: [] }),
    dispose: vi.fn(),
  };
}

describe("HwpWasmDocumentAdapter", () => {
  it("detects HWP, HML, and OLE2 CFB binaries", () => {
    const adapter = new HwpWasmDocumentAdapter(createMockClient());
    const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

    expect(adapter.canHandle("", "notice.hwp", new Uint8Array())).toBe(true);
    expect(adapter.canHandle("application/x-hwp", "doc.bin", new Uint8Array())).toBe(true);
    expect(adapter.canHandle("", "legacy.hml", new Uint8Array())).toBe(true);
    expect(adapter.canHandle("application/octet-stream", "unnamed.bin", ole2)).toBe(true);
    expect(adapter.canHandle("application/pdf", "report.pdf", new Uint8Array())).toBe(false);
    // In Node (no Worker global), .hwpx falls back to lightweight OfficeDocumentAdapter
    expect(adapter.canHandle("application/haansofthwpx", "report.hwpx", new Uint8Array())).toBe(
      false,
    );
  });

  it("loads, retrieves text, searches, and disposes through worker client", async () => {
    const client = createMockClient();
    const adapter = new HwpWasmDocumentAdapter(client);
    const bytes = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

    const info = await adapter.load(
      { bytes, fileName: "sample.hwp", mimeType: "application/x-hwp" },
      { assetsPath: "/vellum-assets" },
    );

    expect(client.init).toHaveBeenCalledWith("http://localhost/vellum-assets/wasm");
    expect(info.pageCount).toBe(1);
    expect((await adapter.getPageText(0)).fullText).toBe("한글 테스트");
    expect((await adapter.search("한글")).query).toBe("한글");

    adapter.dispose();
    expect(client.dispose).toHaveBeenCalledTimes(1);
  });

  it("extracts SVG font families and requests custom webfonts during renderPage", async () => {
    const client = createMockClient();
    client.renderPageSvg = vi
      .fn()
      .mockResolvedValue(
        '<svg xmlns="http://www.w3.org/2000/svg"><text font-family="함초롬바탕">테스트</text></svg>',
      );
    const loader = new WebFontLoader({ fetchImpl: vi.fn() as unknown as typeof fetch });
    const loadSpy = vi.spyOn(loader, "loadFontsForDocument").mockResolvedValue({
      familyMap: new Map([["함초롬바탕", "Noto Sans KR"]]),
      loadedAssets: [],
    });

    const adapter = new HwpWasmDocumentAdapter(client, loader);
    const bytes = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    await adapter.load(
      { bytes, fileName: "sample.hwp", mimeType: "application/x-hwp" },
      { assetsPath: "/vellum-assets", customFontUrl: "/custom-fonts" },
    );

    const fakeCanvas = {
      style: { width: "", height: "" },
      width: 0,
      height: 0,
      getContext: () => null,
    } as unknown as HTMLCanvasElement;
    await adapter.renderPage(0, fakeCanvas, { scale: 1 });

    expect(loadSpy).toHaveBeenCalledTimes(1);
    const [families, baseUrl] = loadSpy.mock.calls[0] ?? [];
    expect([...(families ?? [])]).toEqual(["함초롬바탕"]);
    expect(baseUrl).toBe("/custom-fonts");
    expect(loadSpy.mock.calls[0]?.[2]).toBeUndefined();
    expect(loadSpy.mock.calls[0]?.[3]).toBeInstanceOf(FontScope);
    adapter.dispose();
  });
});

describe("HWP font verification during rendering (#1146)", () => {
  const source = {
    fileName: "sample.hwp",
    mimeType: "application/x-hwp",
    bytes: new Uint8Array([1]),
  };
  const canvas = { style: {}, getContext: () => null } as unknown as HTMLCanvasElement;
  const missing = documentWarnings.fontIntegrity;
  const fallback = documentWarnings.fontIntegrityFallback;
  const options = { customFontUrl: "/fonts", fontIntegrity: { "sample.ttf": "a".repeat(64) } };
  const result = {
    familyMap: new Map(),
    loadedAssets: [],
    warnings: [missing, "Loader detail", missing],
  };

  function fixture() {
    const client = createMockClient();
    const open = client.open;
    client.open = async (...args) => ({ ...(await open(...args)), warnings: ["Original warning"] });
    client.renderPageSvg = async () => '<svg><text font-family="Sample">A</text></svg>';
    const loader = new WebFontLoader();
    const load = vi.spyOn(loader, "loadFontsForDocument").mockResolvedValue(result);
    return { client, load, adapter: new HwpWasmDocumentAdapter(client, loader) };
  }

  it("adds a warning once to the active document and notifies engine subscribers", async () => {
    const { adapter, load } = fixture();
    const engine = new VellumEngine({ ...options, adapters: [adapter] });
    const file = new File([source.bytes], source.fileName, { type: source.mimeType });
    const info = await engine.load(file);
    const original = info.warnings;
    expect(load).not.toHaveBeenCalled();
    const updated = vi.fn();
    const unsubscribe = engine.subscribe((state) => {
      if (state.document?.warnings !== original) updated(state.document?.warnings);
    });
    await engine.renderPage(0, canvas);
    expect(load).toHaveBeenCalledExactlyOnceWith(
      new Set(["Sample"]),
      "/fonts",
      options.fontIntegrity,
      expect.any(FontScope),
    );
    const first = info.warnings;
    expect(first).toEqual(["Original warning", missing]);
    expect(original).toEqual(["Original warning"]);
    await engine.renderPage(0, canvas);
    expect(info.warnings).toBe(first);
    expect(updated).toHaveBeenCalledExactlyOnceWith(first);
    load.mockResolvedValueOnce({ ...result, warnings: [fallback] });
    await engine.renderPage(0, canvas);
    expect(info.warnings).toEqual(["Original warning", missing, fallback]);
    expect(updated).toHaveBeenCalledTimes(2);
    unsubscribe();
    engine.dispose();
  });

  it("shares a single scope across pages and preserves it until a new HWP commits (#1250)", async () => {
    const { client, load, adapter } = fixture();
    const open = client.open;
    client.open = async (...args) => {
      const info = await open(...args);
      return { ...info, pageCount: 2, pages: [...info.pages, { ...info.pages[0], pageIndex: 1 }] };
    };
    await adapter.load(source, options);
    await adapter.renderPage(0, canvas, { scale: 1 });
    const scope = load.mock.calls[0][3];
    if (!scope) throw new Error("Missing initial font scope");
    const release = vi.spyOn(scope, "release");
    await adapter.renderPage(1, canvas, { scale: 1 });
    expect(load.mock.calls[1][3]).toBe(scope);
    vi.spyOn(client, "open").mockRejectedValueOnce(new Error("Load failed"));
    await expect(adapter.load(source, options)).rejects.toThrow("Load failed");
    expect(release).not.toHaveBeenCalled();
    await adapter.renderPage(0, canvas, { scale: 1 });
    expect(load.mock.calls[2][3]).toBe(scope);
    await adapter.load(source, options);
    expect(release).toHaveBeenCalledOnce();
    await adapter.renderPage(0, canvas, { scale: 1 });
    const next = load.mock.calls[3][3];
    if (!next) throw new Error("Missing replacement font scope");
    expect(next).not.toBe(scope);
    const releaseNext = vi.spyOn(next, "release");
    await adapter.load(source, {});
    expect(releaseNext).toHaveBeenCalledOnce();
    adapter.dispose();
  });

  it.each(["replace", "dispose", "cancel"])(
    "drops a late font warning after %s",
    async (action) => {
      const { adapter, load } = fixture();
      let release!: () => void;
      const ready = new Promise<void>((resolve) => {
        release = resolve;
      });
      load.mockImplementationOnce(async () => {
        await ready;
        return result;
      });
      const first = await adapter.load(source, options);
      const controller = new AbortController();
      const pending = adapter.renderPage(0, canvas, { scale: 1, signal: controller.signal });
      await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
      const scope = load.mock.calls[0][3];
      if (!scope) throw new Error("Missing page font scope");
      const releaseScope = vi.spyOn(scope, "release");
      const next = action === "replace" ? await adapter.load(source, {}) : undefined;
      if (action === "dispose") adapter.dispose();
      if (action === "cancel") controller.abort();
      expect(releaseScope).toHaveBeenCalledTimes(action === "cancel" ? 0 : 1);
      release();
      await pending;
      expect(first.warnings).toEqual(["Original warning"]);
      if (next) expect(next.warnings).toEqual(["Original warning"]);
      adapter.dispose();
      expect(releaseScope).toHaveBeenCalledOnce();
    },
  );

  it("distinguishes skipped and verified fallback outcomes in both languages", () => {
    const ko = getMessages("ko").ui.documentWarningMessages;
    expect(ko?.[missing]).toContain("표시되지 않을 수 있습니다");
    expect(ko?.[fallback]).toContain("검증된 대체 글꼴");
    const en = getMessages("en").ui.documentWarningMessages;
    expect(en?.[missing]).toContain("text may be missing");
    expect(en?.[fallback]).toContain("verified substitute");
  });
});
