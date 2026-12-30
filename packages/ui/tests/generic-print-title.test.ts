import type { Annotation, DocumentInfo, VellumEngine } from "@vellum-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { printDocumentHighDpi } from "../src/controllers/print-controller.js";

const sourceTitle = "Studio & Workshop.pdf";
const escapedTitle = "Studio &amp; Workshop.pdf";

function printFixture() {
  const doc: DocumentInfo = {
    title: sourceTitle,
    mimeType: "application/pdf",
    pageCount: 3,
    pages: [0, 1, 2].map((pageIndex) => ({ pageIndex, width: 200, height: 300, rotation: 0 })),
    outline: [],
  };
  const highlight: Annotation = {
    id: "sample",
    pageIndex: 2,
    author: null,
    createdAt: null,
    rect: { x: 0.1, y: 0.1, width: 0.4, height: 0.2 },
    color: { r: 255, g: 255, b: 0, a: 180 },
    kind: { type: "highlight", quads: [] },
  };
  const rendered: number[] = [];
  const printed: string[] = [];
  const remove = vi.fn();
  const listAnnotations = vi.fn(async () => [highlight]);
  const engine = {
    getState: () => ({ loaded: true, document: doc, rotation: 0 }),
    listAnnotations,
    renderPage: async (index: number, canvas: HTMLCanvasElement) => {
      rendered.push(index);
      canvas.width = 200;
      canvas.height = 300;
    },
  } as unknown as VellumEngine;

  function canvas() {
    // Track the real highlight drawing pass in each page's stand-in image.
    const ctx = { save: vi.fn(), restore: vi.fn(), fillRect: vi.fn() };
    return {
      getContext: () => ctx,
      toDataURL() {
        const marked = ctx.fillRect.mock.calls.length > 0;
        ctx.fillRect.mockClear();
        return `page-${rendered.at(-1)}-${marked ? "marked" : "plain"}`;
      },
    };
  }

  function frame() {
    let html = "";
    return {
      style: {},
      setAttribute: vi.fn(),
      contentDocument: {
        open: vi.fn(),
        write: (text: string) => {
          html += text;
        },
        close: vi.fn(),
      },
      contentWindow: { focus: vi.fn(), print: () => printed.push(html) },
      remove,
    };
  }

  vi.useFakeTimers();
  vi.stubGlobal("document", {
    title: "Studio host",
    createElement: (tag: string) => (tag === "canvas" ? canvas() : frame()),
    body: { appendChild: vi.fn() },
  });

  async function print(options?: Parameters<typeof printDocumentHighDpi>[1]) {
    const before = printed.length;
    const job = printDocumentHighDpi(engine, options);
    await vi.runAllTimersAsync();
    const count = await job;
    expect(printed).toHaveLength(before + 1);
    expect(remove).toHaveBeenCalledTimes(before + 1);
    expect(engine.getState().document?.title).toBe(sourceTitle);
    expect(document.title).toBe("Studio host");
    const html = printed[before];
    return {
      count,
      title: /<title>(.*?)<\/title>/.exec(html)?.[1],
      pages: Array.from(html.matchAll(/<img src="([^"]+)"/g), (match) => match[1]),
    };
  }
  return { print, rendered, listAnnotations, printed };
}

describe("generic print titles (#1228)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps the original title by default and isolates consecutive print jobs", async () => {
    const { print, printed } = printFixture();
    expect((await print()).title).toBe(escapedTitle);
    expect((await print({ genericPrintTitle: true, locale: "ko" })).title).toBe("문서");
    expect((await print({ genericPrintTitle: true })).title).toBe("Document");
    expect((await print({ genericPrintTitle: true, locale: "en" })).title).toBe("Document");
    expect((await print({ genericPrintTitle: false, locale: "ko" })).title).toBe(escapedTitle);
    for (const html of printed.slice(1, 4)) expect(html).not.toContain("Workshop.pdf");
  });

  it.each([false, true])(
    "preserves page order and annotation selection with genericPrintTitle=%s",
    async (genericPrintTitle) => {
      const { print, rendered, listAnnotations } = printFixture();
      const options = { genericPrintTitle, locale: "ko", pageIndices: [2, 0] } as const;
      const title = genericPrintTitle ? "문서" : escapedTitle;
      expect(await print({ ...options, includeAnnotations: false })).toEqual({
        count: 2,
        title,
        pages: ["page-2-plain", "page-0-plain"],
      });
      expect(listAnnotations).not.toHaveBeenCalled();
      expect(await print({ ...options, includeAnnotations: true })).toEqual({
        count: 2,
        title,
        pages: ["page-2-marked", "page-0-plain"],
      });
      expect(listAnnotations).toHaveBeenCalledTimes(1);
      expect(rendered).toEqual([2, 0, 2, 0]);
    },
  );
});
