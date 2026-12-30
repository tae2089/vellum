import { VellumError } from "../errors.js";
import { extractBoundary } from "./email-headers.js";

export type AbortKind = "none" | "timeout" | "caller";

export interface RequestGuard {
  readonly controller: AbortController;
  readonly getAbortKind: () => AbortKind;
  readonly cleanup: () => void;
}

export interface BoundedResponse {
  readonly bytes: Uint8Array;
  readonly headers: Headers;
}

const CR = 13;
const LF = 10;
const DASH = 45;
const SPACE = 32;
const TAB = 9;
const MAX_MIME_BOUNDARY_CHARS = 70;

interface MultipartDelimiter {
  readonly start: number;
  readonly afterLine: number;
  readonly closing: boolean;
}

function findCrlf(raw: Uint8Array, start: number): number {
  let lf = raw.indexOf(LF, start);
  while (lf >= 0 && raw[lf - 1] !== CR) {
    lf = raw.indexOf(LF, lf + 1);
  }
  return lf < 0 ? -1 : lf - 1;
}

function readDelimiter(
  raw: Uint8Array,
  marker: Uint8Array,
  start: number,
): MultipartDelimiter | undefined {
  if (!marker.every((byte, pos) => raw[start + pos] === byte)) return undefined;
  let cursor = start + marker.byteLength;
  const closing = raw[cursor] === DASH && raw[cursor + 1] === DASH;
  if (closing) cursor += 2;
  while (raw[cursor] === SPACE || raw[cursor] === TAB) cursor++;
  if (raw[cursor] === CR && raw[cursor + 1] === LF) {
    return { start, afterLine: cursor + 2, closing };
  }
  if (closing && cursor === raw.byteLength) return { start, afterLine: cursor, closing };
  return undefined;
}

function findDelimiter(
  raw: Uint8Array,
  marker: Uint8Array,
  lineStart: number,
): MultipartDelimiter | undefined {
  let start = lineStart;
  while (start < raw.byteLength) {
    const delimiter = readDelimiter(raw, marker, start);
    if (delimiter) return delimiter;
    const lineEnd = findCrlf(raw, start);
    if (lineEnd < 0) return undefined;
    start = lineEnd + 2;
  }
  return undefined;
}

function findPayloadStart(raw: Uint8Array, headerStart: number, limit: number): number {
  let start = headerStart;
  while (start < limit) {
    const lineEnd = findCrlf(raw, start);
    if (lineEnd < 0 || lineEnd >= limit) return -1;
    if (lineEnd === start) return lineEnd + 2;
    start = lineEnd + 2;
  }
  return -1;
}

/** Extracts the first part using the delimiter-line grammar in RFC 2046 §5.1.1. */
export function unwrapMultipartBody(raw: Uint8Array, contentType: string): Uint8Array {
  const boundary = extractBoundary(contentType);
  if (
    !boundary ||
    boundary.length > MAX_MIME_BOUNDARY_CHARS ||
    boundary.endsWith(" ") ||
    /[^a-z0-9'()+_,./:=? -]/i.test(boundary)
  ) {
    return raw;
  }
  const marker = new TextEncoder().encode(`--${boundary}`);
  const first = findDelimiter(raw, marker, 0);
  if (!first || first.closing) return raw;
  const next = findDelimiter(raw, marker, first.afterLine);
  const payloadStart = findPayloadStart(raw, first.afterLine, next?.start ?? raw.byteLength);
  if (payloadStart < 0) return raw;
  // The CRLF introducing the next delimiter belongs to the frame.
  const payloadEnd = next ? Math.max(payloadStart, next.start - 2) : raw.byteLength;
  return raw.subarray(payloadStart, payloadEnd);
}

function concatChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function abortErrorForKind(kind: AbortKind, label: string): VellumError {
  if (kind === "timeout") {
    return new VellumError("FETCH_FAILED", `${label} timed out.`);
  }
  return new VellumError("FETCH_FAILED", `${label} was aborted.`);
}

function createRequestGuard(timeoutMs?: number, externalSignal?: AbortSignal): RequestGuard {
  const controller = new AbortController();
  let abortKind: AbortKind = "none";

  const timer =
    timeoutMs !== undefined
      ? setTimeout(() => {
          if (abortKind === "none") abortKind = "timeout";
          controller.abort(new Error("Request timed out"));
        }, timeoutMs)
      : undefined;

  const onExternalAbort = () => {
    if (abortKind === "none") abortKind = "caller";
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      abortKind = "caller";
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  return {
    controller,
    getAbortKind: () => abortKind,
    cleanup: () => {
      if (timer !== undefined) clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    },
  };
}

function raceWithAbort<T>(
  promise: Promise<T>,
  guard: RequestGuard,
  label: string,
  onAbort?: () => void,
): Promise<T> {
  const { signal } = guard.controller;
  if (signal.aborted) {
    onAbort?.();
    return Promise.reject(abortErrorForKind(guard.getAbortKind(), label));
  }
  return new Promise<T>((resolve, reject) => {
    const handleAbort = () => {
      onAbort?.();
      reject(abortErrorForKind(guard.getAbortKind(), label));
    };
    signal.addEventListener("abort", handleAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", handleAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", handleAbort);
        if (signal.aborted) {
          reject(abortErrorForKind(guard.getAbortKind(), label));
        } else {
          reject(err);
        }
      },
    );
  });
}

function isExceededContentLength(headers: Headers, maxResponseBytes: number): boolean {
  const raw = headers.get("content-length");
  if (raw === null || raw.trim() === "") return false;
  const declared = Number(raw);
  return Number.isFinite(declared) && declared > maxResponseBytes;
}

async function readStreamBounded(
  stream: ReadableStream<Uint8Array>,
  guard: RequestGuard,
  maxResponseBytes: number,
  label: string,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const cancelReader = () => {
    void reader.cancel().catch(() => {});
  };
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const result = await raceWithAbort(reader.read(), guard, label, cancelReader);
      if (result.done) break;
      const chunk = result.value;
      if (!chunk || chunk.byteLength === 0) continue;
      totalBytes += chunk.byteLength;
      if (totalBytes > maxResponseBytes) {
        cancelReader();
        guard.controller.abort(new Error("Response size cap exceeded"));
        throw new VellumError("FETCH_FAILED", `${label} response exceeds maxResponseBytes.`);
      }
      chunks.push(chunk);
    }
    return concatChunks(chunks, totalBytes);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore if reader was already released during cancellation.
    }
  }
}

async function readArrayBufferBounded(
  res: Response,
  guard: RequestGuard,
  maxResponseBytes: number,
  label: string,
): Promise<Uint8Array> {
  const buf = await raceWithAbort(res.arrayBuffer(), guard, label);
  const raw = new Uint8Array(buf);
  if (raw.byteLength > maxResponseBytes) {
    guard.controller.abort(new Error("Response size cap exceeded"));
    throw new VellumError("FETCH_FAILED", `${label} response exceeds maxResponseBytes.`);
  }
  return raw;
}

export interface GuardedFetchRequest {
  readonly url: string;
  readonly accept: string;
  readonly label: string;
  readonly headers: Record<string, string>;
  readonly fetchImpl: typeof fetch;
  readonly maxResponseBytes: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/**
 * Fetches a DICOMweb response while enforcing timeout, caller abort, and incremental
 * cumulative byte cap continuously until the full response body is consumed (#906, #1298).
 */
export async function fetchDicomWebBounded(req: GuardedFetchRequest): Promise<BoundedResponse> {
  const guard = createRequestGuard(req.timeoutMs, req.signal);
  try {
    if (guard.controller.signal.aborted) {
      throw abortErrorForKind(guard.getAbortKind(), req.label);
    }
    const fetchPromise = req.fetchImpl(req.url, {
      headers: { accept: req.accept, ...req.headers },
      signal: guard.controller.signal,
    });
    const res = await raceWithAbort(fetchPromise, guard, req.label);
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      throw new VellumError("FETCH_FAILED", `${req.label} failed: HTTP ${res.status}`);
    }
    if (isExceededContentLength(res.headers, req.maxResponseBytes)) {
      void res.body?.cancel().catch(() => {});
      guard.controller.abort(new Error("Response size cap exceeded"));
      throw new VellumError("FETCH_FAILED", `${req.label} response exceeds maxResponseBytes.`);
    }
    const bytes = res.body
      ? await readStreamBounded(res.body, guard, req.maxResponseBytes, req.label)
      : await readArrayBufferBounded(res, guard, req.maxResponseBytes, req.label);
    return { bytes, headers: res.headers };
  } finally {
    guard.cleanup();
  }
}
