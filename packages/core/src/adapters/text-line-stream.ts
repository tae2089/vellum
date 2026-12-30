import type { RandomAccessSource } from "../random-access-source.js";
import { scanTextLine } from "./text-line-scan.js";

const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024;

interface TextStreamOptions {
  chunkBytes?: number;
  createDecoder?: (firstChunk: Uint8Array) => TextDecoder;
}

type TextConsumer = (text: string) => boolean | undefined | Promise<boolean | undefined>;

/** Decode text incrementally (UTF-8 by default), returning false when the consumer stops early. */
export async function streamTextChunks(
  source: RandomAccessSource,
  onChunk: TextConsumer,
  options?: TextStreamOptions,
): Promise<boolean> {
  const chunkBytes = options?.chunkBytes ?? DEFAULT_CHUNK_BYTES;
  let decoder: TextDecoder | undefined;
  let offset = 0;
  while (offset < source.size) {
    const len = Math.min(chunkBytes, source.size - offset);
    const chunk = await source.readSlice(offset, len);
    offset += len;
    decoder ??= options?.createDecoder?.(chunk) ?? new TextDecoder("utf-8", { fatal: false });
    const text = decoder.decode(chunk, { stream: offset < source.size });
    if ((await onChunk(text)) === false) return false;
  }
  return true;
}

/**
 * Streams text lines (UTF-8 by default) from a `RandomAccessSource` in fixed-size chunks (`4 MiB` default)
 * using incremental decoding so 1 GB+ OBJ/IFC/DXF files never materialize in RAM (#3974).
 * Returning `false` from `onLine` stops scanning early.
 */
export async function streamTextLines(
  source: RandomAccessSource,
  onLine: TextConsumer,
  options?: TextStreamOptions,
): Promise<void> {
  let carry = "";
  const finished = await streamTextChunks(
    source,
    async (chunk) => {
      const text = carry + chunk;
      let start = 0;
      // The retained prefix is already scanned, except for a possible final CR.
      let scanFrom = Math.max(0, carry.length - 1);
      while (true) {
        const { end, next } = scanTextLine(text, scanFrom);
        if (end === text.length) break;
        // Leave a CR at the chunk boundary pending until we can distinguish CR from CRLF.
        if (end + 1 === text.length && text.charCodeAt(end) === 13) break;
        if ((await onLine(text.slice(start, end))) === false) return false;
        start = next;
        scanFrom = next;
      }
      carry = text.slice(start);
      return undefined;
    },
    options,
  );
  if (finished && carry.length > 0) {
    await onLine(carry.endsWith("\r") ? carry.slice(0, -1) : carry);
  }
}
