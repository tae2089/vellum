import type { RandomAccessSource } from "../random-access-source.js";

const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024;

type TextConsumer = (text: string) => boolean | undefined | Promise<boolean | undefined>;

/** Decode UTF-8 incrementally, returning false when the consumer stops early. */
export async function streamTextChunks(
  source: RandomAccessSource,
  onChunk: TextConsumer,
  options?: { chunkBytes?: number },
): Promise<boolean> {
  const chunkBytes = options?.chunkBytes ?? DEFAULT_CHUNK_BYTES;
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let offset = 0;
  while (offset < source.size) {
    const len = Math.min(chunkBytes, source.size - offset);
    const chunk = await source.readSlice(offset, len);
    offset += len;
    const text = decoder.decode(chunk, { stream: offset < source.size });
    if ((await onChunk(text)) === false) return false;
  }
  return true;
}

/**
 * Streams UTF-8 text lines from a `RandomAccessSource` in fixed-size chunks (`4 MiB` default)
 * using incremental decoding so 1 GB+ OBJ/IFC/DXF files never materialize in RAM (#3974).
 * Returning `false` from `onLine` stops scanning early.
 */
export async function streamTextLines(
  source: RandomAccessSource,
  onLine: TextConsumer,
  options?: { chunkBytes?: number },
): Promise<void> {
  let carry = "";
  const finished = await streamTextChunks(
    source,
    async (chunk) => {
      const text = carry + chunk;
      let start = 0;
      while (true) {
        const nl = text.indexOf("\n", start);
        if (nl < 0) break;
        const line = text.slice(start, nl > start && text[nl - 1] === "\r" ? nl - 1 : nl);
        if ((await onLine(line)) === false) return false;
        start = nl + 1;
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
