import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageDocumentAdapter } from "../src/adapters/image-adapter.js";
import { PdfWasmDocumentAdapter } from "../src/adapters/pdf-wasm-adapter.js";
import { VellumError } from "../src/errors.js";
import type { WorkerRequest, WorkerResponse } from "../src/worker/protocol.js";
import { PdfWorkerClient } from "../src/worker/worker-client.js";

class MockWorker {
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;
  lastRequest: WorkerRequest | null = null;

  postMessage(message: WorkerRequest): void {
    this.lastRequest = message;
    queueMicrotask(() => {
      if (this.terminated || !this.onmessage) {
        return;
      }
      if (message.type === "init") {
        this.onmessage({
          data: { id: message.id, ok: true, type: "init", engineVersion: "0.1.0+pdfium-wasm" },
        } as MessageEvent<WorkerResponse>);
        return;
      }
      if (message.type === "open") {
        this.onmessage({
          data: {
            id: message.id,
            ok: true,
            type: "open",
            document: {
              title: message.fileName,
              mimeType: "application/pdf",
              pageCount: 1,
              pages: [{ pageIndex: 0, width: 612, height: 792, rotation: 0 }],
              outline: [],
            },
          },
        } as MessageEvent<WorkerResponse>);
        return;
      }
      if (message.type === "render") {
        const pixels = new Uint8ClampedArray(message.pixelWidth * message.pixelHeight * 4);
        pixels[0] = 255;
        this.onmessage({
          data: {
            id: message.id,
            ok: true,
            type: "render",
            width: message.pixelWidth,
            height: message.pixelHeight,
            pixels: pixels.buffer,
          },
        } as MessageEvent<WorkerResponse>);
        return;
      }
      if (message.type === "exportXfdf") {
        this.onmessage({
          data: { id: message.id, ok: false, code: "RENDER_FAILED", message: "xfdf fail" },
        } as MessageEvent<WorkerResponse>);
        return;
      }
      this.onmessage({
        data: { id: message.id, ok: true, type: "close" },
      } as MessageEvent<WorkerResponse>);
    });
  }

  terminate(): void {
    this.terminated = true;
  }
}

describe("Adapters and PdfWorkerClient", () => {
  const originalWorker = globalThis.Worker;
  const originalSelf = globalThis.self;

  afterEach(() => {
    globalThis.Worker = originalWorker;
    globalThis.self = originalSelf;
    vi.restoreAllMocks();
  });

  it("detects PNG, JPEG, WebP, and PDF inputs via MIME, extension, and magic bytes", () => {
    const img = new ImageDocumentAdapter();
    const pdf = new PdfWasmDocumentAdapter();

    expect(img.canHandle("image/png", "file.bin", new Uint8Array())).toBe(true);
    expect(img.canHandle("", "photo.webp", new Uint8Array())).toBe(true);
    expect(img.canHandle("", "unknown", new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(true);
    expect(img.canHandle("", "unknown", new Uint8Array([0xff, 0xd8, 0xff]))).toBe(true);
    expect(img.canHandle("application/pdf", "doc.bin", new Uint8Array())).toBe(false);

    expect(pdf.canHandle("application/pdf", "doc.bin", new Uint8Array())).toBe(true);
    expect(pdf.canHandle("", "sample.pdf", new Uint8Array())).toBe(true);
    expect(pdf.canHandle("", "unknown", new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]))).toBe(true);
    expect(pdf.canHandle("image/png", "a.png", new Uint8Array())).toBe(false);
  });

  it("throws COOP_COEP_MISSING when crossOriginIsolated is false", async () => {
    globalThis.self = { crossOriginIsolated: false } as unknown as typeof globalThis.self;
    const pdf = new PdfWasmDocumentAdapter();

    await expect(
      pdf.load(
        {
          bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]),
          fileName: "a.pdf",
          mimeType: "application/pdf",
        },
        {},
      ),
    ).rejects.toMatchObject({ code: "COOP_COEP_MISSING" });
  });

  it("routes init, open, render, error, and close through Worker RPC", async () => {
    globalThis.Worker = MockWorker as unknown as typeof globalThis.Worker;
    const client = new PdfWorkerClient();

    expect(await client.init("http://localhost/vellum-assets/wasm")).toBe("0.1.0+pdfium-wasm");

    const doc = await client.open(new Uint8Array([1, 2, 3]), "korean.pdf");
    expect(doc.title).toBe("korean.pdf");
    expect(doc.pageCount).toBe(1);

    const pixels = await client.render(0, 2, 2, 0);
    expect(pixels.byteLength).toBe(16);
    expect(pixels[0]).toBe(255);

    await expect(client.exportXfdf()).rejects.toBeInstanceOf(VellumError);
    await expect(client.exportXfdf()).rejects.toMatchObject({ code: "RENDER_FAILED" });

    await client.close();
    client.dispose();
  });
});
