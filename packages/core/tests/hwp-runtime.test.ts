import { afterEach, describe, expect, it, vi } from "vitest";
import { VellumError } from "../src/errors.js";
import { applyHwpEditOperation } from "../src/worker/hwp-edit-ops.js";
import {
  HwpRuntime,
  parseRhwpPageText,
  parseRhwpTextLayout,
  type RhwpDocumentInstance,
  type RhwpModule,
} from "../src/worker/hwp-runtime.js";

function createMockRhwpModule(opts?: { throwPassword?: boolean }): {
  mod: RhwpModule;
  freed: () => boolean;
  cleared: () => boolean;
  cacheLimit: () => number | null;
} {
  let isFreed = false;
  let isCleared = false;
  let limit: number | null = null;

  const instance: RhwpDocumentInstance = {
    pageCount: () => 2,
    getPageInfo: (i) => JSON.stringify({ pageIndex: i, width: 800, height: 1000 }),
    renderPageSvg: (i) => `<svg data-page="${i}"><text>한글 ${i}</text></svg>`,
    getPageText: (i) => JSON.stringify(`페이지 ${i} Vellum 한글 테스트`),
    getPageTextLayout: (i) =>
      JSON.stringify({
        runs: [
          {
            text: `페이지 ${i} Vellum 한글 테스트`,
            x: 80,
            y: 100,
            w: 400,
            h: 20,
            fontSize: 12,
          },
        ],
      }),
    getOutlineNavigation: () => JSON.stringify({ outline: [{ title: "1장 개요", pageIndex: 0 }] }),
    setRenderCacheLimit: (max) => {
      limit = max;
    },
    clearRenderCaches: () => {
      isCleared = true;
    },
    free: () => {
      isFreed = true;
    },
  };

  class MockHwpDocument {
    constructor(_data: Uint8Array) {
      if (opts?.throwPassword) {
        throw new Error("비밀번호가 일치하지 않습니다");
      }
    }
    static openWithPassword(_data: Uint8Array, password: string): RhwpDocumentInstance {
      if (password !== "secret") {
        throw new Error("비밀번호가 일치하지 않습니다");
      }
      return instance;
    }
    pageCount = instance.pageCount;
    getPageInfo = instance.getPageInfo;
    renderPageSvg = instance.renderPageSvg;
    getPageText = instance.getPageText;
    getPageTextLayout = instance.getPageTextLayout;
    getOutlineNavigation = instance.getOutlineNavigation;
    setRenderCacheLimit = instance.setRenderCacheLimit;
    clearRenderCaches = instance.clearRenderCaches;
    free = instance.free;
  }

  return {
    mod: {
      default: vi.fn().mockResolvedValue(undefined),
      // biome-ignore lint/style/useNamingConvention: External @rhwp/core exported class name
      HwpDocument: MockHwpDocument,
    },
    freed: () => isFreed,
    cleared: () => isCleared,
    cacheLimit: () => limit,
  };
}

describe("HwpRuntime", () => {
  it("parses JSON-encoded rhwp page text and normalizes layout spans", () => {
    expect(parseRhwpPageText(JSON.stringify("안녕\r\n한글"))).toBe("안녕\r\n한글");
    const spans = parseRhwpTextLayout(
      JSON.stringify({ runs: [{ text: "제목", x: 100, y: 200, w: 200, h: 25, fontSize: 16 }] }),
      800,
      1000,
    );
    expect(spans).toHaveLength(1);
    expect(spans[0]?.rect).toEqual({ left: 0.125, top: 0.2, width: 0.25, height: 0.025 });
  });

  it("initializes, opens, renders SVG, extracts text, searches, and frees HWP documents", async () => {
    const mock = createMockRhwpModule();
    const runtime = new HwpRuntime(async () => mock.mod);

    await expect(runtime.init("/vellum-assets/wasm")).resolves.toBe("rhwp-wasm");
    const info = runtime.open(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]), "sample.hwp");

    expect(info.pageCount).toBe(2);
    expect(info.outline[0]?.title).toBe("1장 개요");
    expect(mock.cacheLimit()).toBe(12);
    expect(runtime.renderPageSvg(0)).toContain("한글 0");

    const text = runtime.getPageText(1);
    expect(text.fullText).toContain("페이지 1 Vellum 한글 테스트");
    expect(text.spans[0]?.rect.left).toBeCloseTo(0.1);

    const hits = runtime.search("Vellum", { wholeWord: true });
    expect(hits.matches).toHaveLength(2);

    const regexHits = runtime.search("페이지 1", { regex: true });
    expect(regexHits.matches).toHaveLength(1);
    expect(regexHits.matches[0]?.pageIndex).toBe(1);

    runtime.close();
    expect(mock.cleared()).toBe(true);
    expect(mock.freed()).toBe(true);
  });

  it("maps rhwp password errors to VellumError INVALID_PASSWORD", async () => {
    const mock = createMockRhwpModule({ throwPassword: true });
    const runtime = new HwpRuntime(async () => mock.mod);
    await runtime.init("/vellum-assets/wasm");

    try {
      runtime.open(new Uint8Array([1, 2, 3]), "locked.hwp");
      throw new Error("Expected INVALID_PASSWORD error");
    } catch (err) {
      expect(err).toBeInstanceOf(VellumError);
      expect((err as VellumError).code).toBe("INVALID_PASSWORD");
    }
  });
});

describe("HWP worker text measurement (#4108)", () => {
  const measure = (font: string, text: string) => {
    const scope = globalThis as { measureTextWidth?: (font: string, text: string) => number };
    return scope.measureTextWidth?.(font, text);
  };

  async function initMeasurement() {
    const mock = createMockRhwpModule();
    await new HwpRuntime(async () => mock.mod).init("/mock");
  }

  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["missing OffscreenCanvas", undefined],
    [
      "missing 2D context",
      class {
        getContext() {
          return null;
        }
      },
    ],
  ])("uses the requested font size and grapheme clusters with %s", async (_, canvas) => {
    vi.stubGlobal("measureTextWidth", undefined);
    vi.stubGlobal("OffscreenCanvas", canvas);
    await initMeasurement();

    const small = measure("10px sans-serif", "ABC");
    expect(small).toBeGreaterThan(0);
    expect(measure("bold 40px/1.4 sans-serif", "ABC")).toBeCloseTo(Number(small) * 4);
    expect(measure("30pt sans-serif", "ABC")).toBeCloseTo(Number(small) * 4);
    expect(measure("invalid", "ABC")).toBe(small);
    expect(measure("10px sans-serif", "e\u0301")).toBe(measure("10px sans-serif", "é"));
    expect(measure("10px sans-serif", "👩‍👩‍👧‍👦")).toBe(measure("10px sans-serif", "한"));
    expect(measure("10px sans-serif", "")).toBe(0);
  });

  it("keeps a width callback already installed by the host", async () => {
    const installed = vi.fn(() => 123);
    vi.stubGlobal("measureTextWidth", installed);
    await initMeasurement();
    expect(measure("40px serif", "ABC")).toBe(123);
    expect(installed).toHaveBeenCalledWith("40px serif", "ABC");
  });

  it("measures via Canvas when the 2D context is available", async () => {
    vi.stubGlobal("measureTextWidth", undefined);
    const ctx = { font: "", measureText: vi.fn(() => ({ width: 57 })) };
    const getContext = vi.fn(() => ctx);
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext = getContext;
      },
    );
    await initMeasurement();

    expect(measure("bold 40px serif", "AB")).toBe(57);
    expect(measure("10px serif", "C")).toBe(57);
    expect(ctx.font).toBe("10px serif");
    expect(ctx.measureText.mock.calls).toEqual([["AB"], ["C"]]);
    expect(getContext).toHaveBeenCalledExactlyOnceWith("2d");
  });
});

async function pageCountFixture(...counts: number[]) {
  const handles: MockDocument[] = [];
  class MockDocument implements RhwpDocumentInstance {
    private count = counts[handles.length];
    constructor() {
      handles.push(this);
    }
    pageCount = vi.fn(() => this.count);
    getPageInfo = vi.fn(() => "{}");
    getOutlineNavigation = vi.fn(() => "{}");
    getPageText = vi.fn(() => "text");
    getPageTextLayout = () => "{}";
    renderPageSvg = (index: number) => `<svg data-page="${index}"/>`;
    insertParagraph = vi.fn(() => {
      this.count++;
    });
    insertText = vi.fn();
    clearRenderCaches = vi.fn();
    free = vi.fn();
  }

  const runtime = new HwpRuntime(async () => ({
    default: async () => undefined,
    // biome-ignore lint/style/useNamingConvention: External @rhwp/core exported class name
    HwpDocument: MockDocument,
  }));
  await runtime.init("/mock");
  const open = () => runtime.open(new Uint8Array(), "fixture.hwp");
  return { runtime, open, handles };
}

describe("HWP page limit (#1346)", () => {
  const insert = { op: "insertParagraph", sectionIndex: 0, paraIndex: 0, text: "" } as const;
  const limitError = { name: "VellumError", code: "HWP_PAGE_LIMIT" };

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5])(
    "rejects an invalid page count (%s) before reading metadata",
    async (count) => {
      const { open, handles } = await pageCountFixture(count);
      expect(open).toThrowError(expect.objectContaining(limitError));
      expect(handles[0].getPageInfo).not.toHaveBeenCalled();
      expect(handles[0].free).toHaveBeenCalledOnce();
    },
  );

  it("accepts 10,000 pages both on open and after an edit", async () => {
    const { runtime, open, handles } = await pageCountFixture(10_000, 9_999);
    expect(open().pages).toHaveLength(10_000);
    expect(open().pages).toHaveLength(9_999);
    const result = runtime.applyEdit(insert);
    expect(result.pageCount).toBe(10_000);
    expect(result.pages?.at(-1)?.pageIndex).toBe(9_999);
    expect(handles[1].insertParagraph).toHaveBeenCalledOnce();
    runtime.close();
  });

  it("rejects only the over-limit candidate before visiting pages and keeps the previous document", async () => {
    const { runtime, open, handles } = await pageCountFixture(2, 10_001, 1);
    open();
    expect(open).toThrowError(expect.objectContaining(limitError));
    const [previous, rejected] = handles;
    expect(rejected.getPageInfo).not.toHaveBeenCalled();
    expect(rejected.getOutlineNavigation).not.toHaveBeenCalled();
    expect(rejected.getPageText).not.toHaveBeenCalled();
    expect(rejected.free).toHaveBeenCalledOnce();
    expect(previous.free).not.toHaveBeenCalled();
    expect(runtime.renderPageSvg(1)).toContain('data-page="1"');
    expect(runtime.getPageText(1).fullText).toBe("text");
    expect(open().pageCount).toBe(1);
    expect(previous.free).toHaveBeenCalledOnce();
    runtime.close();
    expect(rejected.free).toHaveBeenCalledOnce();
  });

  it("releases a mutated handle once, without rebuilding metadata or replaying the edit", async () => {
    const { runtime, open, handles } = await pageCountFixture(10_000, 1);
    open();
    const doc = handles[0];
    doc.getPageInfo.mockClear();
    expect(() => runtime.applyEdit(insert)).toThrowError(expect.objectContaining(limitError));
    expect(doc.getPageInfo).not.toHaveBeenCalled();
    expect(doc.free).toHaveBeenCalledOnce();
    const closed = expect.objectContaining({ code: "DOCUMENT_NOT_LOADED" });
    expect(() => runtime.applyEdit(insert)).toThrowError(closed);
    expect(() => runtime.search("text")).toThrowError(closed);
    expect(() => runtime.exportDocument({ format: "hwp" })).toThrowError(closed);
    expect(doc.getPageText).not.toHaveBeenCalled();
    expect(doc.insertParagraph).toHaveBeenCalledOnce();
    expect(open().pageCount).toBe(1);
    expect(handles[1].insertParagraph).not.toHaveBeenCalled();
    expect(runtime.applyEdit(insert).pageCount).toBe(2);
    runtime.close();
    expect(doc.free).toHaveBeenCalledOnce();
  });

  it.each([9_999, 10_000])(
    "checks the page count after a partially completed insert starting at %i pages",
    async (count) => {
      const { runtime, open, handles } = await pageCountFixture(count);
      open();
      const doc = handles[0];
      doc.getPageInfo.mockClear();
      doc.pageCount.mockClear();
      const failure = new VellumError("PAGE_OPERATION_FAILED", "Text insertion failed.");
      doc.insertText.mockImplementationOnce(() => {
        throw failure;
      });
      const edit = () => runtime.applyEdit({ ...insert, text: "추가" });
      if (count === 10_000) {
        expect(edit).toThrowError(expect.objectContaining(limitError));
        expect(doc.free).toHaveBeenCalledOnce();
        expect(edit).toThrowError(expect.objectContaining({ code: "DOCUMENT_NOT_LOADED" }));
      } else {
        expect(edit).toThrowError(failure);
        expect(doc.free).not.toHaveBeenCalled();
        expect(runtime.renderPageSvg(0)).toContain('data-page="0"');
      }
      expect(doc.insertParagraph).toHaveBeenCalledOnce();
      expect(doc.insertText).toHaveBeenCalledOnce();
      expect(doc.pageCount).toHaveBeenCalledOnce();
      expect(doc.pageCount).toHaveReturnedWith(count + 1);
      expect(doc.getPageInfo).not.toHaveBeenCalled();
      runtime.close();
      expect(doc.free).toHaveBeenCalledOnce();
    },
  );

  it("checks the count in the edit helper without taking ownership of the caller's handle", async () => {
    const { runtime, open, handles } = await pageCountFixture(10_000);
    open();
    const doc = handles[0];
    expect(() => applyHwpEditOperation(doc, insert)).toThrowError(
      expect.objectContaining(limitError),
    );
    expect(doc.insertParagraph).toHaveBeenCalledOnce();
    expect(doc.free).not.toHaveBeenCalled();
    runtime.close();
  });
});
