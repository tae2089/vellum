import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { VellumEngine } from "../src/engine.js";
import type { DocumentAdapter, DocumentInfo, DocumentSource } from "../src/types.js";

const url = "https://example.invalid/attachment.pdf";

function documentInfo(pageCount: number): DocumentInfo {
  return {
    title: "Active",
    mimeType: "application/pdf",
    pageCount,
    pages: Array.from({ length: pageCount }, (_, pageIndex) => ({
      pageIndex,
      width: 600,
      height: 800,
      rotation: 0,
    })),
    outline: [],
  };
}

async function open() {
  const host = { maxDocumentBytes: 4 };
  const original = documentInfo(1);
  const merged = documentInfo(2);
  const mergeDocument = vi
    .fn<NonNullable<DocumentAdapter["mergeDocument"]>>()
    .mockResolvedValue(merged);
  const engine = new VellumEngine({
    // Like the viewer, expose a live host setting while keeping per-load overrides local.
    get maxDocumentBytes() {
      return host.maxDocumentBytes;
    },
    adapters: [
      {
        id: "merge-fixture",
        canHandle: () => true,
        load: async () => original,
        renderPage: vi.fn(),
        mergeDocument,
        dispose: vi.fn(),
      },
    ],
  });
  onTestFinished(() => engine.dispose());
  await engine.load(new Uint8Array(6), { maxDocumentBytes: 6 });

  async function expectBlocked(source: DocumentSource, sizeBytes: number, maxDocumentBytes = 4) {
    await expect(engine.mergeDocument(source)).rejects.toMatchObject({
      name: "VellumError",
      code: "FETCH_FAILED",
      details: { sizeBytes, maxDocumentBytes },
    });
    expect(mergeDocument).not.toHaveBeenCalled();
    expect(engine.getState().document).toBe(original);
    expect(engine.isDocumentDirty()).toBe(false);
    expect(engine.getPendingEdits()).toBeNull();
  }
  return { host, engine, merged, mergeDocument, expectBlocked };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("mergeDocument size limits (#1322)", () => {
  it.each([
    { kind: "File", source: new File(["12345"], "attachment.pdf") },
    { kind: "Blob", source: new Blob(["12345"]) },
    { kind: "Uint8Array", source: new Uint8Array(5) },
    { kind: "ArrayBuffer", source: new ArrayBuffer(5) },
  ])("checks the $kind against the host limit before merging", async ({ source }) => {
    const { expectBlocked } = await open();
    const read = source instanceof Blob ? vi.spyOn(source, "arrayBuffer") : null;
    await expectBlocked(source, 5);
    if (read) expect(read).not.toHaveBeenCalled();
  });

  it("uses the current host value on each attempt and accepts an exact fit", async () => {
    const { host, engine, merged, mergeDocument, expectBlocked } = await open();
    const file = new File(["1234"], "supplement.pdf");
    host.maxDocumentBytes = 3;
    await expectBlocked(file, file.size, 3);
    host.maxDocumentBytes = file.size;
    await expect(engine.mergeDocument(file)).resolves.toBe(merged);
    expect(mergeDocument).toHaveBeenCalledExactlyOnceWith(
      new TextEncoder().encode("1234"),
      file.name,
    );
    expect(engine.getState().document).toBe(merged);
    expect(engine.isDocumentDirty()).toBe(true);
  });

  it("rejects an oversized HEAD before fetching any PDF ranges", async () => {
    const { expectBlocked } = await open();
    const declared = 1024 * 1024;
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(null, {
        headers: { "accept-ranges": "bytes", "content-length": String(declared), etag: '"v1"' },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    await expectBlocked(new URL(url), declared);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({ method: "HEAD" }));
  });

  it("stops an unknown-length response at the limit in force when the merge began", async () => {
    const { host, expectBlocked } = await open();
    const cancel = vi.fn();
    const chunks = [new Uint8Array(4), new Uint8Array(1), new Uint8Array(2)];
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const chunk = chunks.shift();
          if (chunk) controller.enqueue(chunk);
          else controller.close();
        },
        cancel,
      },
      { highWaterMark: 0 },
    );
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_, init) => {
      if (init?.method === "HEAD") {
        host.maxDocumentBytes = 12;
        return new Response(null, { status: 405 });
      }
      return new Response(body);
    });
    vi.stubGlobal("fetch", fetch);
    await expectBlocked(url, 5);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledOnce();
    expect(chunks).toHaveLength(1);
  });
});
