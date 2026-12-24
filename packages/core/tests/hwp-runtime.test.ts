import { describe, expect, it, vi } from "vitest";
import { VellumError } from "../src/errors.js";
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
