import { expect, vi } from "vitest";
import type { RandomAccessSource } from "../../src/random-access-source.js";
import { diffJsonValues, formatParityDiffs } from "../xlsx-wasm-parity/diff.js";

/** Tracks bounded reads while exposing only a small initial prefix to the adapter. */
export function trackStreamSource(bytes: Uint8Array, maxSliceBytes: number) {
  const readSlice = vi.fn(async (offset: number, length: number) => {
    if (offset < 0 || length <= 0 || length > maxSliceBytes || offset + length > bytes.byteLength) {
      throw new Error(`Unexpected stream read: offset=${offset}, length=${length}`);
    }
    return bytes.subarray(offset, offset + length);
  });
  const readAll = vi.fn(async () => {
    throw new Error("The streaming path must not call readAll");
  });
  const source: RandomAccessSource = {
    kind: "blob",
    size: bytes.byteLength,
    headerBytes: bytes.subarray(0, Math.min(64, bytes.byteLength - 1)),
    readSlice,
    readAll,
  };
  function assertStreamWasRead(): void {
    expect(readAll, "Unexpected readAll in the streaming path").not.toHaveBeenCalled();
    expect(readSlice, "No slices read by the streaming path").toHaveBeenCalled();
  }
  return { source, readSlice, assertStreamWasRead };
}

/** Compares decoded output by field path and preserves entity ordering. */
export function assertStreamParity(
  buffered: unknown,
  streamed: unknown,
  context = "Buffered and streaming outputs differ",
): void {
  const differences = diffJsonValues(buffered, streamed);
  if (differences.length > 0) {
    throw new Error(`${context}:\n${formatParityDiffs(differences)}`);
  }
}

export async function runStreamPair<T>(
  bytes: Uint8Array,
  maxSliceBytes: number,
  parseBuffered: (input: Uint8Array) => T,
  parseStreamed: (source: RandomAccessSource) => Promise<T>,
) {
  const buffered = parseBuffered(bytes);
  const tracked = trackStreamSource(bytes, maxSliceBytes);
  const streamed = await parseStreamed(tracked.source);
  tracked.assertStreamWasRead();
  return { buffered, streamed, readSlice: tracked.readSlice };
}
