import { VellumError } from "./errors.js";
import type { PdfAttachment, PdfAttachmentMeta } from "./pdf-attachments.js";
import { scriptWorker } from "./script-worker.js";
import type { TrustedTypesPolicyLike } from "./trusted-scripts.js";
import type { MetadataReply } from "./worker/pdf-metadata-worker.js";

type Metadata = Extract<MetadataReply, { kind: "ok" }>["value"];
type Listed = Extract<MetadataReply, { kind: "listed" }>["value"];
type Source = Blob | ArrayBuffer | Uint8Array;
const DEFAULT_METADATA_TIMEOUT_MS = 15_000;

interface Options {
  signal?: AbortSignal;
  trustedTypesPolicy?: TrustedTypesPolicyLike;
  timeoutMs?: number;
}

function resolveTimeoutMs(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : DEFAULT_METADATA_TIMEOUT_MS;
}

/** A deferred row shows the stored byte count until a host requests the original data. */
export type PdfAttachmentRow =
  | PdfAttachment
  | (Omit<PdfAttachment, "data"> & {
      read: () => Promise<PdfAttachment>;
    });
type DeferredMetadata = Omit<Metadata, "pdfAttachments"> & { pdfAttachments: PdfAttachmentRow[] };

function failed() {
  return new VellumError("PDF_METADATA_FAILED", "Could not read PDF layers and attachments.");
}

/** Keep the reader in its Worker so only the selected data crosses to the viewer. */
function connectRows(
  thread: Worker,
  signal: AbortSignal,
  list: PdfAttachmentMeta[],
  timeoutMs: number,
): PdfAttachmentRow[] {
  const pending = new Map<
    number,
    {
      id: string;
      resolve: (file: PdfAttachment) => void;
      reject: (error: VellumError) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  let nextId = 0;
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener("abort", stop);
    thread.terminate();
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(failed());
    }
    pending.clear();
  }
  signal.addEventListener("abort", stop, { once: true });
  thread.onerror = (event) => {
    event.preventDefault();
    stop();
  };
  thread.onmessageerror = stop;
  thread.onmessage = ({ data }: MessageEvent<MetadataReply>) => {
    if (data?.kind !== "attachment") return stop();
    const request = pending.get(data.requestId);
    if (!request || request.id !== data.value?.id) return stop();
    clearTimeout(request.timer);
    pending.delete(data.requestId);
    request.resolve(data.value);
  };
  function read(id: string) {
    return new Promise<PdfAttachment>((resolve, reject) => {
      if (stopped) return reject(failed());
      const requestId = ++nextId;
      pending.set(requestId, { id, resolve, reject, timer: setTimeout(stop, timeoutMs) });
      try {
        thread.postMessage({ type: "read-attachment", requestId, id });
      } catch {
        stop();
      }
    });
  }
  return list.map(({ compressedSize, ...meta }) => ({
    ...meta,
    size: compressedSize,
    read: () => read(meta.id),
  }));
}

function unavailable(): PdfAttachment {
  return {
    id: "",
    fileName: "",
    mimeType: "",
    description: "",
    size: 0,
    compressed: false,
    data: new Uint8Array(0),
    skippedReason: "PDF_ATTACHMENT_LIMIT_EXCEEDED",
  };
}

function start(
  thread: Worker,
  source: Source,
  deferred: boolean,
  timeoutMs: number,
  signal?: AbortSignal,
) {
  return new Promise<Metadata | Listed | "encrypted" | null>((resolve, reject) => {
    if (signal?.aborted) return resolve(null);
    function finish(result: Metadata | Listed | "encrypted" | null | VellumError) {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (result instanceof VellumError) reject(result);
      else resolve(result);
    }
    const abort = () => finish(null);
    const fail = () => finish(failed());
    const timer = setTimeout(fail, timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    thread.onerror = (event) => {
      event.preventDefault();
      fail();
    };
    thread.onmessageerror = fail;
    thread.onmessage = ({ data }: MessageEvent<MetadataReply>) => {
      if (data?.kind === "encrypted") finish("encrypted");
      else if (data?.kind === "ok" && !deferred) finish(data.value);
      else if (data?.kind === "listed" && deferred) finish(data.value);
      else if (
        data?.kind === "error" &&
        (data.code === "PDF_STRUCTURE_LIMIT_EXCEEDED" ||
          data.code === "PDF_DATA_LIMIT_EXCEEDED" ||
          data.code === "PDF_ATTACHMENT_LIMIT_EXCEEDED")
      ) {
        finish(
          new VellumError(data.code, "PDF data exceeds the processing limit.", {
            details: data.details,
          }),
        );
      } else fail();
    };
    try {
      // Transfer an exact copy. The host still owns its original, possibly a subarray.
      const owned =
        source instanceof Blob
          ? source
          : source instanceof ArrayBuffer
            ? source.slice(0)
            : new Uint8Array(source).buffer;
      thread.postMessage(
        deferred ? { type: "list", source: owned } : owned,
        owned instanceof Blob ? [] : [owned],
      );
    } catch {
      fail();
    }
  });
}

async function run(
  source: Source,
  options: Options,
  deferred: boolean,
): Promise<Metadata | DeferredMetadata | "encrypted" | null> {
  const { signal } = options;
  if (signal?.aborted) return null;
  let thread: Worker | undefined;
  try {
    const Worker = scriptWorker(options.trustedTypesPolicy);
    thread = new Worker(new URL("./worker/pdf-metadata-worker.js", import.meta.url), {
      type: "module",
    });
    const timeoutMs = resolveTimeoutMs(options.timeoutMs);
    const result = await start(thread, source, deferred, timeoutMs, signal);
    if (signal?.aborted || !result) return null;
    if (result === "encrypted") return result;
    if (!deferred) return result as Metadata;
    if (!signal) throw failed();
    const { pdfAttachments, limitExceeded, ...layers } = result as Listed;
    if (!pdfAttachments.length)
      return { ...layers, pdfAttachments: limitExceeded ? [unavailable()] : [] };
    const rows = connectRows(thread, signal, pdfAttachments, timeoutMs);
    thread = undefined; // Ownership moved to the reader until the document signal is aborted.
    return { ...layers, pdfAttachments: rows };
  } catch (error) {
    if (error instanceof VellumError) throw error;
    throw failed();
  } finally {
    thread?.terminate();
  }
}

/** Explicitly extract all files and terminate the one-shot Worker. */
export function readPdfMetadataInWorker(source: Source, options: Options = {}) {
  return run(source, options, false) as Promise<Metadata | "encrypted" | null>;
}

/** Read just the list. Abort the supplied document signal to release the reader. */
export function openPdfMetadataInWorker(
  source: Source,
  options: Options & { signal: AbortSignal },
) {
  return run(source, options, true);
}
