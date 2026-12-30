import { VellumError } from "../errors.js";
import type { RandomAccessSource } from "../random-access-source.js";

const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024;

export function assertStreamLineLength(length: number, maxLineChars: number | undefined): void {
  if (maxLineChars !== undefined && length > maxLineChars) {
    throw new VellumError(
      "STREAMING_MEMORY_LIMIT_EXCEEDED",
      `Text line length (${length} UTF-16 code units) exceeds streaming limit (${maxLineChars}).`,
      { details: { lineChars: length, maxLineChars } },
    );
  }
}

/**
 * Streams UTF-8 text lines from a `RandomAccessSource` in fixed-size chunks (`4 MiB` default)
 * using `{ stream: true }` decoding so 1 GB+ OBJ/IFC/DXF files never materialize in RAM (#3974).
 * Returning `false` from `onLine` stops scanning early.
 */
export async function streamTextLines(
  source: RandomAccessSource,
  onLine: (line: string) => boolean | undefined | Promise<boolean | undefined>,
  options?: { chunkBytes?: number; maxLineChars?: number },
): Promise<void> {
  const chunkBytes = options?.chunkBytes ?? DEFAULT_CHUNK_BYTES;
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let carry = "";
  let offset = 0;

  while (offset < source.size) {
    const len = Math.min(chunkBytes, source.size - offset);
    const chunk = await source.readSlice(offset, len);
    offset += len;
    const isFinal = offset >= source.size;
    const text = carry + decoder.decode(chunk, { stream: !isFinal });
    let start = 0;
    while (true) {
      const nl = text.indexOf("\n", start);
      if (nl < 0) break;
      const end = nl > start && text[nl - 1] === "\r" ? nl - 1 : nl;
      assertStreamLineLength(end - start, options?.maxLineChars);
      const line = text.slice(start, end);
      if ((await onLine(line)) === false) return;
      start = nl + 1;
    }
    carry = text.slice(start);
    // A trailing CR may still belong to a line terminator split across chunks.
    assertStreamLineLength(carry.length - Number(carry.endsWith("\r")), options?.maxLineChars);
  }
  if (carry.length > 0) {
    await onLine(carry.endsWith("\r") ? carry.slice(0, -1) : carry);
  }
}
