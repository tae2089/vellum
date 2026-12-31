import { afterEach, describe, expect, it, vi } from "vitest";
import { VellumEngine } from "../src/engine.js";
import { VellumError } from "../src/errors.js";
import {
  DEFAULT_LOCAL_CHUNK_SIZE,
  LOCAL_CHUNK_STREAM_THRESHOLD_BYTES,
  readBlobInChunks,
} from "../src/local-file-chunk-reader.js";
import type { DocumentAdapter, LoadProgress } from "../src/types.js";

const smallChunk = 64 * 1024;
const large = new Blob([new Uint8Array(LOCAL_CHUNK_STREAM_THRESHOLD_BYTES + 17)]);
const fileType = { type: "application/pdf" };
type Kind = "File" | "Blob";
type Stage = "whole" | "middle" | "last";

function makeSource(kind: Kind, payload: BlobPart) {
  return kind === "File"
    ? new File([payload], "sample.pdf", fileType)
    : new Blob([payload], fileType);
}

function gate() {
  let open!: () => void;
  const ready = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { ready, open };
}

/** Hold the result of a real local read until the test has cancelled it. */
function pauseRead(source: Blob, stage: Stage, chunkSize: number) {
  const started = gate();
  const release = gate();
  const reads: number[] = [];
  const last = Math.floor((source.size - 1) / chunkSize);
  const target = stage === "whole" ? 0 : stage === "middle" ? 1 : last;
  function observe(part: Blob, offset: number) {
    const read = part.arrayBuffer.bind(part);
    vi.spyOn(part, "arrayBuffer").mockImplementation(async () => {
      reads.push(offset);
      const bytes = await read();
      if (offset === target * chunkSize) {
        started.open();
        await release.ready;
      }
      return bytes;
    });
    return part;
  }
  const slice = source.slice.bind(source);
  const slices = vi
    .spyOn(source, "slice")
    .mockImplementation((start = 0, end, type) => observe(slice(start, end, type), start));
  if (stage === "whole") observe(source, 0);
  function expectStopped(progress: LoadProgress[]) {
    const offsets = Array.from({ length: target + 1 }, (_, i) => i * chunkSize);
    expect(reads).toEqual(offsets);
    expect(slices).toHaveBeenCalledTimes(stage === "whole" ? 0 : offsets.length);
    expect(progress.map(({ loaded }) => loaded)).toEqual(offsets.slice(1));
    expect(progress.some(({ ratio }) => ratio === 1)).toBe(false);
  }
  async function finishRead() {
    release.open();
    // Let the late arrayBuffer result and its continuations run before inspecting the spies.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return { started: started.ready, finishRead, expectStopped };
}

function engineFixture() {
  const canHandle = vi.fn(() => true);
  const load = vi.fn<DocumentAdapter["load"]>(async ({ fileName }) => ({
    title: fileName,
    mimeType: fileType.type,
    pageCount: 1,
    pages: [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }],
    outline: [],
  }));
  const adapter: DocumentAdapter = {
    id: "local-test",
    canHandle,
    load,
    renderPage: async () => {},
    dispose: () => {},
  };
  const engine = new VellumEngine({ adapters: [adapter], allowedAdapters: [adapter.id] });
  const completed = vi.fn();
  engine.subscribe((state) => {
    if (state.loaded || state.loadProgress?.ratio === 1) completed();
  });
  function expectUnopened() {
    expect(canHandle).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    expect(engine.getState()).toMatchObject({
      loading: false,
      loaded: false,
      loadProgress: null,
      document: null,
      errorCode: "DOCUMENT_OPEN_FAILED",
    });
  }
  function expectNext() {
    expect(canHandle).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
    expect(engine.getState()).toMatchObject({
      document: { title: "next.pdf" },
      loaded: true,
      loading: false,
      errorCode: null,
    });
  }
  return { engine, completed, expectUnopened, expectNext };
}

async function expectCancelled(pending: Promise<unknown>) {
  await expect(pending).rejects.toBeInstanceOf(VellumError);
  await expect(pending).rejects.toMatchObject({ code: "DOCUMENT_OPEN_FAILED" });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(["File", "Blob"] as const)("Local %s cancellation (#1259)", (kind) => {
  it.each(["middle", "last"] as const)(
    "discards a late %s slice in readBlobInChunks",
    async (stage) => {
      const source = makeSource(kind, new Uint8Array(2 * smallChunk + 17));
      const paused = pauseRead(source, stage, smallChunk);
      const controller = new AbortController();
      const progress: LoadProgress[] = [];
      const pending = readBlobInChunks(source, {
        chunkSize: smallChunk,
        maxDocumentBytes: source.size,
        signal: controller.signal,
        onProgress: (event) => progress.push(event),
      });
      await paused.started;
      controller.abort();
      await expectCancelled(pending);
      await paused.finishRead();
      paused.expectStopped(progress);
    },
  );

  it.each(["whole", "middle", "last"] as const)(
    "never selects an adapter after cancellation during the %s read and opens a new file",
    async (stage) => {
      const source = makeSource(kind, stage === "whole" ? "sample" : large);
      const paused = pauseRead(source, stage, DEFAULT_LOCAL_CHUNK_SIZE);
      const controller = new AbortController();
      const progress: LoadProgress[] = [];
      const { engine, completed, expectUnopened, expectNext } = engineFixture();
      const pending = engine.load(source, {
        signal: controller.signal,
        onProgress: (event) => progress.push(event),
      });
      await paused.started;
      controller.abort();
      await expectCancelled(pending);
      expect(completed).not.toHaveBeenCalled();
      expectUnopened();
      await engine.load(new File(["new document"], "next.pdf", fileType));
      await paused.finishRead();
      paused.expectStopped(progress);
      expectNext();
    },
  );

  it("discards the final bytes if the chunk reader's progress callback cancels", async () => {
    const source = makeSource(kind, "one chunk");
    const controller = new AbortController();
    const progress = vi.fn(() => controller.abort());
    await expectCancelled(
      readBlobInChunks(source, {
        signal: controller.signal,
        maxDocumentBytes: source.size,
        onProgress: progress,
      }),
    );
    expect(progress).toHaveBeenCalledTimes(1);
  });

  it("stops forwarding progress when an engine subscriber cancels first", async () => {
    const source = makeSource(kind, large);
    const controller = new AbortController();
    const { engine, expectUnopened } = engineFixture();
    const onProgress = vi.fn();
    engine.subscribe(({ loadProgress }) => {
      if (loadProgress) controller.abort();
    });
    await expectCancelled(engine.load(source, { signal: controller.signal, onProgress }));
    expect(onProgress).not.toHaveBeenCalled();
    expectUnopened();
  });

  it.each(["first", "final"] as const)(
    "honors cancellation inside the %s progress callback",
    async (when) => {
      const source = makeSource(kind, large);
      const slices = vi.spyOn(source, "slice");
      const { engine, expectUnopened } = engineFixture();
      const controller = new AbortController();
      const progress: LoadProgress[] = [];
      await expectCancelled(
        engine.load(source, {
          signal: controller.signal,
          onProgress: (event) => {
            progress.push(event);
            if (when === "first" || event.ratio === 1) controller.abort();
          },
        }),
      );
      const count = when === "first" ? 1 : Math.ceil(source.size / DEFAULT_LOCAL_CHUNK_SIZE);
      expect(slices).toHaveBeenCalledTimes(count);
      expect(progress).toHaveLength(count);
      expect(progress.at(-1)?.loaded).toBe(
        when === "first" ? DEFAULT_LOCAL_CHUNK_SIZE : source.size,
      );
      expectUnopened();
    },
  );

  it.each(["whole", "chunked", "reader"] as const)(
    "skips an already cancelled %s read",
    async (mode) => {
      const source = makeSource(kind, mode === "whole" ? "sample" : large);
      const slices = vi.spyOn(source, "slice");
      const read = vi.spyOn(source, "arrayBuffer");
      const { engine, expectUnopened } = engineFixture();
      const controller = new AbortController();
      controller.abort();
      const options = {
        signal: controller.signal,
        maxDocumentBytes: source.size,
        onProgress: vi.fn(),
      };
      if (mode === "reader") await expectCancelled(readBlobInChunks(source, options));
      else {
        await expectCancelled(engine.load(source, options));
        expectUnopened();
      }
      expect(read).not.toHaveBeenCalled();
      expect(slices).not.toHaveBeenCalled();
      expect(options.onProgress).not.toHaveBeenCalled();
    },
  );
});

it("preserves an explicit VellumError when cancelling and immediately opening another file", async () => {
  const { engine, expectNext } = engineFixture();
  const controller = new AbortController();
  const reason = new VellumError("DOCUMENT_OPEN_FAILED", "Host cancelled");
  let next: Promise<unknown> | undefined;
  const first = engine.load(large, {
    signal: controller.signal,
    onProgress: ({ ratio }) => {
      if (ratio !== 1) return;
      queueMicrotask(() =>
        queueMicrotask(() => {
          controller.abort(reason);
          next = engine.load(new File(["next"], "next.pdf", fileType));
        }),
      );
    },
  });
  await expect(first).rejects.toBe(reason);
  await next;
  expectNext();
});

it.each(["success", "failure"])("releases local abort listeners on read %s", async (outcome) => {
  const controller = new AbortController();
  const { signal } = controller;
  const add = vi.spyOn(signal, "addEventListener");
  const remove = vi.spyOn(signal, "removeEventListener");
  const blob = new Blob(["sample"]);
  if (outcome === "failure") {
    vi.spyOn(blob, "arrayBuffer").mockRejectedValueOnce(new Error("Read failed"));
    await expect(new VellumEngine().load(blob, { signal })).rejects.toThrow("Read failed");
  } else {
    await engineFixture().engine.load(blob, { signal });
  }
  expect(add).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledWith("abort", add.mock.calls[0][1]);
});

describe("cancelling after the adapter has started opening a local file (#4581)", () => {
  const info = (title: string) => ({
    title,
    mimeType: fileType.type,
    pageCount: 1,
    pages: [{ pageIndex: 0, width: 600, height: 800, rotation: 0 as const }],
    outline: [],
  });

  /** An adapter that reads the rest of the file itself, as the PDF Worker does. */
  function streamingEngine() {
    const started = gate();
    const release = gate();
    const load = vi.fn<DocumentAdapter["load"]>(async ({ fileName, bytes, randomAccess }) => {
      if (!randomAccess || bytes.byteLength === randomAccess.size) return info(fileName);
      started.open();
      await release.ready;
      return info(fileName);
    });
    const adapter: DocumentAdapter = {
      id: "streaming-test",
      supportsRandomAccess: true,
      canHandle: () => true,
      load,
      renderPage: async () => {},
      dispose: () => {},
    };
    const engine = new VellumEngine({ adapters: [adapter], allowedAdapters: [adapter.id] });
    return { engine, load, started: started.ready, release: release.open };
  }
  const largeFile = () => new File([large], "large.pdf", fileType);

  it("discards the document that finishes opening late", async () => {
    const { engine, started, release } = streamingEngine();
    const controller = new AbortController();
    const pending = engine.load(largeFile(), { signal: controller.signal });
    await started;
    controller.abort();
    release();
    await expectCancelled(pending);
    expect(engine.getState()).toMatchObject({
      loading: false,
      loaded: false,
      document: null,
      errorCode: "DOCUMENT_OPEN_FAILED",
    });
  });

  it("keeps the document that was already open", async () => {
    const { engine, started, release } = streamingEngine();
    await engine.load(new File(["first"], "first.pdf", fileType));
    const controller = new AbortController();
    const pending = engine.load(largeFile(), { signal: controller.signal });
    await started;
    controller.abort();
    release();
    await expectCancelled(pending);
    expect(engine.getState()).toMatchObject({
      loading: false,
      loaded: true,
      document: { title: "first.pdf" },
    });
  });

  it("reports the cancellation when opening also fails", async () => {
    const { engine, load } = streamingEngine();
    const controller = new AbortController();
    const reason = new VellumError("DOCUMENT_OPEN_FAILED", "Host cancelled");
    load.mockImplementationOnce(async () => {
      controller.abort(reason);
      throw new VellumError("STREAMING_MEMORY_LIMIT_EXCEEDED", "Too large");
    });
    await expect(engine.load(largeFile(), { signal: controller.signal })).rejects.toBe(reason);
  });
});
