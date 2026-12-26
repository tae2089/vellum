import { VellumError } from "./errors.js";
import { redactUrlForError } from "./url-policy.js";

const HEADER_INSPECT_BYTES = 2048;

export interface ByteRange {
  start: number;
  end: number;
}

export function isLinearizedPdfHeader(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, Math.min(bytes.byteLength, HEADER_INSPECT_BYTES));
  const text = new TextDecoder("utf-8", { fatal: false }).decode(sample);
  return text.startsWith("%PDF-") && text.includes("/Linearized");
}

export function mergeRangeHeaders(
  base: Record<string, string> | undefined,
  extra: Record<string, string>,
): Record<string, string> {
  return { ...(base ?? {}), ...extra };
}

export function computeCachedByteRanges(
  cacheKeys: Iterable<number>,
  chunkSize: number,
  totalSize: number,
  hasFullBuffer: boolean,
): ByteRange[] {
  if (hasFullBuffer) return totalSize > 0 ? [{ start: 0, end: totalSize }] : [];
  const sorted = [...cacheKeys].sort((a, b) => a - b);
  const out: ByteRange[] = [];
  for (const idx of sorted) {
    const start = idx * chunkSize;
    const end = Math.min(totalSize, start + chunkSize);
    const last = out[out.length - 1];
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else if (end > start) out.push({ start, end });
  }
  return out;
}

export function readCachedSliceFromChunks(
  cache: ReadonlyMap<number, Uint8Array>,
  fullBuffer: Uint8Array | null,
  chunkSize: number,
  totalSize: number,
  offset: number,
  size: number,
): Uint8Array | null {
  if (size <= 0) return new Uint8Array(0);
  if (offset < 0 || totalSize <= 0) return null;
  const start = Math.floor(offset);
  const end = start + Math.ceil(size);
  if (end > totalSize) return null;
  if (fullBuffer) return fullBuffer.subarray(start, end);
  const out = new Uint8Array(end - start);
  let written = 0;
  while (written < out.byteLength) {
    const cursor = start + written;
    const chunkIndex = Math.floor(cursor / chunkSize);
    const chunk = cache.get(chunkIndex);
    if (!chunk) return null;
    const chunkOffset = cursor - chunkIndex * chunkSize;
    const available = chunk.byteLength - chunkOffset;
    if (available <= 0) return null;
    const toCopy = Math.min(available, out.byteLength - written);
    out.set(chunk.subarray(chunkOffset, chunkOffset + toCopy), written);
    written += toCopy;
  }
  return out;
}

export function matchesContentRange(
  contentRange: string | null,
  start: number,
  end: number,
  totalSize: number,
  actualLength: number,
): boolean {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(contentRange?.trim() ?? "");
  return (
    !!match &&
    Number(match[1]) === start &&
    Number(match[2]) === end &&
    Number(match[3]) === totalSize &&
    actualLength === end - start + 1
  );
}

export function validateContentRangeHeader(
  url: string,
  contentRange: string,
  start: number,
  end: number,
  totalSize: number,
  actualLength: number,
): void {
  if (!matchesContentRange(contentRange, start, end, totalSize, actualLength)) {
    const safeUrl = redactUrlForError(url);
    throw new VellumError(
      "FETCH_FAILED",
      `Invalid or mismatched 206 Content-Range header for ${safeUrl}`,
      {
        details: { contentRange, start, end, actualLength, url: safeUrl },
      },
    );
  }
}
