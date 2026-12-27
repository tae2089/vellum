import { VellumError } from "../errors.js";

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

export function findBytes(haystack: Uint8Array, needle: Uint8Array, start = 0): number {
  const limit = haystack.byteLength - needle.byteLength;
  for (let i = start; i <= limit; i++) {
    let ok = true;
    for (let j = 0; j < needle.byteLength; j++) {
      if (haystack[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

export function unwrapMultipartBody(raw: Uint8Array, contentType: string): Uint8Array {
  const match = /boundary\s*=\s*"?([^";\s]+)"?/i.exec(contentType);
  if (!match?.[1]) return raw;
  const enc = new TextEncoder();
  const boundary = enc.encode(`--${match[1]}`);
  const first = findBytes(raw, boundary, 0);
  if (first < 0) return raw;
  const hdrEnd = findBytes(raw, enc.encode("\r\n\r\n"), first);
  if (hdrEnd < 0) return raw;
  const payloadStart = hdrEnd + 4;
  const next = findBytes(raw, boundary, payloadStart);
  if (next < 0) return raw.subarray(payloadStart);
  const trimmedEnd = next >= 2 && raw[next - 2] === 13 && raw[next - 1] === 10 ? next - 2 : next;
  return raw.subarray(payloadStart, trimmedEnd);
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
