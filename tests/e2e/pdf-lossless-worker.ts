import { optimizePdfBytes, optimizePdfBytesAsync } from "../../packages/core/dist/pdf-optimizer.js";
import { PdfiumRuntime } from "../../packages/core/dist/worker/pdfium-runtime.js";
import { compareLosslessPages } from "../../packages/core/tests/pdf-lossless-comparison.js";
import { losslessFixture } from "./pdf-lossless-fixture.js";

function reopen(runtime: PdfiumRuntime, bytes: Uint8Array, failAt = -1) {
  const info = runtime.open(bytes, "sample.pdf");
  return {
    pageCount: info.pageCount,
    geometry: () => info.pages.map(({ width, height, rotation }) => [width, height, rotation]),
    async render(index: number) {
      if (index === failAt) throw new Error("Simulated render failure");
      // Integer page sizes at one pixel per point. PDFium applies /Rotate
      // itself. Read the intrinsic rotation after loading the page.
      const { width, height } = info.pages[index];
      const rgba = new Uint8Array(runtime.renderPage(index, width, height, 0));
      const { rotation } = runtime.requireDoc().pages[index];
      return { width, height, rotation, rgba };
    },
  };
}

async function check(wasm: string) {
  const source = losslessFixture();
  const optimized = optimizePdfBytes(source.slice());
  const asyncCopy = await optimizePdfBytesAsync(source.slice());
  const original = new PdfiumRuntime();
  const copy = new PdfiumRuntime();
  await Promise.all([original.init(wasm), copy.init(wasm)]);
  async function compare(bytes: Uint8Array, failAt = -1) {
    try {
      const left = reopen(original, source);
      const right = reopen(copy, bytes, failAt);
      const pages = await compareLosslessPages(left, right);
      return {
        counts: [left.pageCount, right.pageCount],
        original: left.geometry(),
        copy: right.geometry(),
        pages,
        matches: pages.length > 0 && pages.every((page) => page.status === "match"),
      };
    } finally {
      original.close();
      copy.close();
    }
  }

  return {
    sizes: [source.byteLength, optimized.bytes.byteLength, asyncCopy.bytes.byteLength],
    removed: optimized.removedObjectCount,
    deduplicated: optimized.deduplicatedStreamCount,
    optimized: await compare(optimized.bytes),
    asyncCopy: await compare(asyncCopy.bytes),
    reordered: await compare(optimizePdfBytes(losslessFixture([2, 1, 3, 4])).bytes),
    geometry: await compare(losslessFixture([1, 2, 4, 3])),
    missing: await compare(losslessFixture([1, 2, 3])),
    failed: await compare(optimized.bytes, 1),
  };
}

export type LosslessReport = Awaited<ReturnType<typeof check>>;

// Generate the input inside this Worker. Only numbers and verdicts leave it.
self.onmessage = async ({ data }: MessageEvent<string>) => {
  try {
    self.postMessage(await check(data));
  } catch {
    self.postMessage(null);
  }
};
