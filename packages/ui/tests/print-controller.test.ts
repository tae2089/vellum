import type { DocumentInfo, VellumEngine } from "@vellum-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildPrintDocumentHtml,
  printDocumentHighDpi,
} from "../src/controllers/print-controller.js";
import { waitForFrameImages } from "../src/controllers/print-renderer.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("print-controller", () => {
  it("builds print HTML with escaped title and full-page image elements", () => {
    const html = buildPrintDocumentHtml(
      ["data:image/png;base64,AAA=", "data:image/png;base64,BBB="],
      'Report <2026> & "Final"',
    );
    expect(html).toContain("@page { margin: 0; }");
    expect(html).toContain("Report &lt;2026&gt; &amp; &quot;Final&quot;");
    expect(html).toContain('alt="Page 1"');
    expect(html).toContain('alt="Page 2"');
  });

  it("uses img.decode() when available and resolves on abort", async () => {
    const decode = vi.fn().mockResolvedValue(undefined);
    const frameDoc = {
      querySelectorAll: () => [{ complete: false, decode }],
    } as unknown as Document;
    await waitForFrameImages(frameDoc);
    expect(decode).toHaveBeenCalledTimes(1);

    const controller = new AbortController();
    const pendingDoc = {
      querySelectorAll: () => [{ complete: false, decode: () => new Promise<void>(() => {}) }],
    } as unknown as Document;
    const wait = waitForFrameImages(pendingDoc, controller.signal);
    controller.abort();
    await expect(wait).resolves.toBeUndefined();
  });

  it("defers iframe cleanup until afterprint fires on frameWin", async () => {
    vi.useFakeTimers();
    const listeners = new Map<string, () => void>();
    const iframeRemove = vi.fn();
    const print = vi.fn();
    vi.stubGlobal("document", {
      title: "Host",
      createElement: (tag: string) => {
        if (tag === "canvas") {
          return {
            width: 0,
            height: 0,
            getContext: () => null,
            toDataURL: () => "data:image/png;base64,AAA=",
          };
        }
        return {
          style: {},
          setAttribute: vi.fn(),
          remove: iframeRemove,
          contentDocument: {
            open: vi.fn(),
            write: vi.fn(),
            close: vi.fn(),
            querySelectorAll: () => [],
          },
          contentWindow: {
            focus: vi.fn(),
            print,
            addEventListener: (event: string, cb: () => void) => listeners.set(event, cb),
            removeEventListener: (event: string) => listeners.delete(event),
          },
        };
      },
      body: { appendChild: vi.fn() },
    });

    const doc: DocumentInfo = {
      title: "Sample.pdf",
      mimeType: "application/pdf",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }],
      outline: [],
    };
    const engine = {
      getState: () => ({
        loaded: true,
        loading: false,
        loadProgress: null,
        error: null,
        errorCode: null,
        document: doc,
        currentPage: 1,
        zoom: 1,
        rotation: 0 as const,
        crossOriginIsolated: false,
      }),
      renderPage: async (_i: number, c: HTMLCanvasElement) => {
        c.width = 600;
        c.height = 800;
      },
    } as unknown as VellumEngine;

    const job = printDocumentHighDpi(engine, { scale: 1 });
    await vi.advanceTimersByTimeAsync(60);
    expect(print).toHaveBeenCalledTimes(1);
    expect(iframeRemove).not.toHaveBeenCalled();

    listeners.get("afterprint")?.();
    await expect(job).resolves.toBe(1);
    expect(iframeRemove).toHaveBeenCalledTimes(1);
  });
});
