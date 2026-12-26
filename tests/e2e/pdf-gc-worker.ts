import { readClassicSource } from "../../packages/core/dist/pdf-classic-xref.js";
import { optimizePdfBytes } from "../../packages/core/dist/pdf-optimizer.js";
import { getBinaryWasmModule } from "../../packages/core/dist/worker/binary-wasm-bridge.js";
import { analyzePdfGcWithWasm } from "../../packages/core/dist/worker/binary-wasm-extra.js";
import { loadVellumCoreModule } from "../../packages/core/dist/worker/pdfium-loader.js";

let loaded: ReturnType<typeof loadVellumCoreModule> | undefined;

function ids(bytes: Uint8Array) {
  return readClassicSource(bytes)
    .objects.map((obj) => obj.objectNumber)
    .sort((a, b) => a - b);
}

async function compare(source: Uint8Array, base: string) {
  // Supply the actual module only to the analyzer. The optimizer must run
  // independently with no registered WASM backend, even on repeated calls.
  loaded ??= loadVellumCoreModule(base);
  const report = analyzePdfGcWithWasm(source, await loaded);
  if (!report) throw new Error("WASM GC analysis unavailable");
  if (getBinaryWasmModule() !== null) throw new Error("Unexpected shared optimizer backend");
  const input = ids(source);
  if (
    report.totalObjects !== input.length ||
    report.reachableObjects + report.unreachableObjectNumbers.length !== input.length
  ) {
    throw new Error("Unexpected WASM object count");
  }
  const removed = new Set(report.unreachableObjectNumbers);
  for (const { duplicateObj } of report.duplicateStreams) removed.add(duplicateObj);
  const kept = input.filter((id) => !removed.has(id));
  // The fixtures have only two streams. Any proposed rewrite must point
  // from the second stream to the first, never to a retained dictionary.
  if (
    report.duplicateStreams.some(
      ({ canonicalObj, duplicateObj }) => canonicalObj !== 6 || duplicateObj !== 7,
    )
  ) {
    throw new Error("Unexpected canonical stream");
  }
  const result = optimizePdfBytes(source, { removeUnusedObjects: true, deduplicateStreams: true });
  return {
    wasm: {
      removed: report.unreachableObjectNumbers.length,
      deduplicated: report.duplicateStreams.length,
      kept,
    },
    ts: {
      removed: result.removedObjectCount,
      deduplicated: result.deduplicatedStreamCount ?? 0,
      kept: ids(result.bytes),
    },
    optimized: result.bytes,
  };
}

export type GcComparison = Awaited<ReturnType<typeof compare>>;

self.onmessage = async ({ data }: MessageEvent<{ source: Uint8Array; base: string }>) => {
  try {
    self.postMessage(await compare(data.source, data.base));
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : "GC comparison failed" });
  }
};
