import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openPdfMetadataInWorker, readPdfMetadataInWorker } from "../src/pdf-metadata-client.js";
import type { MetadataReply } from "../src/worker/pdf-metadata-worker.js";

let current: MockThread;
class MockThread {
  constructor() {
    current = this;
  }
  onmessage?: (event: { data: MetadataReply }) => void;
  postMessage = vi.fn();
  terminate = vi.fn();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("Worker", MockThread);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("transfers only a copy of the selected bytes and preserves the limit error", async () => {
  const source = Uint8Array.of(0, 1, 2, 3);
  const read = readPdfMetadataInWorker(source.subarray(1, 3));
  const [copy, transfers] = current.postMessage.mock.calls[0];
  expect([...new Uint8Array(copy)]).toEqual([1, 2]);
  expect(transfers).toEqual([copy]);
  expect(copy).not.toBe(source.buffer);
  const details = { kind: "object-stream-body-bytes", limit: 48 * 1024 * 1024 };
  current.onmessage?.({ data: { kind: "error", code: "PDF_DATA_LIMIT_EXCEEDED", details } });
  await expect(read).rejects.toMatchObject({ code: "PDF_DATA_LIMIT_EXCEEDED", details });
  expect(current.terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("terminates a stalled metadata reader and allows the next document to load", async () => {
  const read = readPdfMetadataInWorker(new Blob());
  vi.advanceTimersByTime(15_000);
  await expect(read).rejects.toMatchObject({ code: "PDF_METADATA_FAILED" });
  const first = current;
  expect(first.terminate).toHaveBeenCalledOnce();
  const next = readPdfMetadataInWorker(new Blob());
  const value = { pdfLayers: [], pdfAttachments: [] };
  current.onmessage?.({ data: { kind: "ok", value } });
  await expect(next).resolves.toEqual(value);
  expect(current).not.toBe(first);
  expect(current.terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("cancels without reporting a document failure", async () => {
  const controller = new AbortController();
  const read = readPdfMetadataInWorker(new ArrayBuffer(8), { signal: controller.signal });
  controller.abort();
  await expect(read).resolves.toBeNull();
  expect(current.terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

async function openReader() {
  const controller = new AbortController();
  const opening = openPdfMetadataInWorker(new Blob(), { signal: controller.signal });
  const meta = {
    id: "att-4",
    fileName: "readme.txt",
    compressedSize: 14,
    mimeType: "text/plain",
    description: "",
    compressed: true,
  };
  current.onmessage?.({
    data: { kind: "listed", value: { pdfLayers: [], pdfAttachments: [meta] } },
  });
  const result = await opening;
  if (!result || result === "encrypted") throw new Error("Missing metadata");
  const row = result.pdfAttachments[0];
  if (!("read" in row)) throw new Error("Expected a deferred attachment");
  expect(current.postMessage).toHaveBeenCalledTimes(1);
  expect(current.terminate).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  return { row, controller };
}

it.each(["timeout", "abort", "error"])("stops pending and future reads on %s", async (mode) => {
  const { row, controller } = await openReader();
  const first = row.read();
  const next = row.read();
  if (mode === "timeout") vi.advanceTimersByTime(15_000);
  if (mode === "abort") controller.abort();
  if (mode === "error")
    current.onmessage?.({ data: { kind: "error", code: "PDF_METADATA_FAILED" } });
  for (const read of [first, next, row.read()]) {
    await expect(read).rejects.toMatchObject({ code: "PDF_METADATA_FAILED" });
  }
  expect(current.terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("closes the worker after the count warning while retaining the layer list", async () => {
  const controller = new AbortController();
  const opening = openPdfMetadataInWorker(new Blob(), { signal: controller.signal });
  const pdfLayers = [{ id: "ocg-8", visible: true, name: "Notes", objNum: 8 }];
  current.onmessage?.({
    data: { kind: "listed", value: { pdfLayers, pdfAttachments: [], limitExceeded: true } },
  });
  await expect(opening).resolves.toMatchObject({
    pdfLayers,
    pdfAttachments: [{ skippedReason: "PDF_ATTACHMENT_LIMIT_EXCEEDED" }],
  });
  expect(current.terminate).toHaveBeenCalledOnce();
});
