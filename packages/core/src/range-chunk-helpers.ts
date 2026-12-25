import { VellumError } from "./errors.js";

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

export function validateContentRangeHeader(
  url: string,
  contentRange: string,
  start: number,
  end: number,
  totalSize: number,
  actualLength: number,
): void {
  const crMatch = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(contentRange.trim());
  if (!crMatch) {
    throw new VellumError("FETCH_FAILED", `Invalid or missing Content-Range header for ${url}`, {
      details: { contentRange, start, end },
    });
  }
  const crStart = Number.parseInt(crMatch[1] ?? "-1", 10);
  const crEnd = Number.parseInt(crMatch[2] ?? "-1", 10);
  const crTotalRaw = crMatch[3] ?? "*";
  const crTotalValid = crTotalRaw === "*" || Number.parseInt(crTotalRaw, 10) === totalSize;
  if (crStart !== start || crEnd !== end || !crTotalValid || actualLength !== end - start + 1) {
    throw new VellumError(
      "FETCH_FAILED",
      `Mismatched 206 Content-Range (${contentRange}) for requested bytes=${start}-${end}`,
      { details: { contentRange, start, end, actualLength } },
    );
  }
}
