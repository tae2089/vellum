import { afterEach, describe, expect, it, vi } from "vitest";
import { HwpWasmDocumentAdapter } from "../src/adapters/hwp-adapter.js";
import { WebFontLoader } from "../src/fonts/font-loader.js";

const FONT = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0, 1, 0, 0]);

describe("HWP PDF export with host fonts (#2534)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("draws Korean text with the configured web font and removes it on dispose", async () => {
    const installed = new Set<string>();
    const drawn: { font: string; installed: string[] }[] = [];
    vi.stubGlobal(
      "FontFace",
      class {
        constructor(public family: string) {}
        async load() {
          return this;
        }
      },
    );
    vi.stubGlobal("document", {
      fonts: {
        add: (face: { family: string }) => installed.add(face.family),
        delete: (face: { family: string }) => installed.delete(face.family),
      },
    });
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        constructor(
          readonly width: number,
          readonly height: number,
        ) {}
        getContext() {
          return {
            font: "",
            clearRect() {},
            measureText: () => ({ width: 64 }),
            fillText() {
              drawn.push({ font: this.font, installed: [...installed] });
            },
            getImageData: (_x: number, _y: number, w: number, h: number) => ({
              data: new Uint8ClampedArray(w * h * 4),
            }),
          };
        }
      },
    );
    const manifest = {
      fontList: [{ id: "Host", family: "Host Sans", file: "host.woff2", weight: "400" }],
      matchPatterns: [{ match: "함초롬*", target: "Host", type: "wildcard" }],
      fallback: "Host",
    };
    vi.stubGlobal("fetch", async (url: string | URL) =>
      String(url).endsWith(".woff2")
        ? new Response(FONT)
        : new Response(JSON.stringify(manifest), {
            headers: { "content-type": "application/json" },
          }),
    );
    const adapter = new HwpWasmDocumentAdapter(
      {
        init: async () => "1",
        open: async () => ({
          format: "hwp",
          fileName: "a.hwp",
          pageCount: 1,
          pages: [{ pageIndex: 0, width: 595, height: 842, rotation: 0 }],
        }),
        renderPageSvg: async () => '<svg><text font-family="함초롬바탕">한</text></svg>',
        getPageText: async () => ({ pageIndex: 0, fullText: "한", spans: [] }),
        search: async () => ({ query: "", total: 0, matches: [] }),
        dispose() {},
      } as unknown as ConstructorParameters<typeof HwpWasmDocumentAdapter>[0],
      new WebFontLoader(),
    );
    await adapter.load(
      { bytes: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]), fileName: "a.hwp" } as never,
      { customFontUrl: "https://fonts.example/" } as never,
    );

    await adapter.exportToPdfBytes();

    expect(drawn).toEqual([
      { font: expect.stringContaining('"Host Sans"'), installed: ["Host Sans"] },
    ]);
    adapter.dispose();
    expect([...installed]).toEqual([]);
  });
});
