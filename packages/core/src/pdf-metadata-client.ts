import { VellumError } from "./errors.js";
import { scriptWorker } from "./script-worker.js";
import type { TrustedTypesPolicyLike } from "./trusted-scripts.js";
import type { MetadataReply } from "./worker/pdf-metadata-worker.js";

type Metadata = Extract<MetadataReply, { kind: "ok" }>["value"];

function failed() {
  return new VellumError("PDF_METADATA_FAILED", "Could not read PDF layers and attachments.");
}

/**
 * Read layers and files away from both the UI and the PDF renderer.
 * A null result denotes cancellation. Encrypted inputs need a decrypted snapshot.
 */
export async function readPdfMetadataInWorker(
  source: Blob | ArrayBuffer | Uint8Array,
  options: { signal?: AbortSignal; trustedTypesPolicy?: TrustedTypesPolicyLike } = {},
): Promise<Metadata | "encrypted" | null> {
  const { signal } = options;
  if (signal?.aborted) return null;
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    const Worker = scriptWorker(options.trustedTypesPolicy);
    const thread = new Worker(new URL("./worker/pdf-metadata-worker.js", import.meta.url), {
      type: "module",
    });
    worker = thread;
    return await new Promise<Metadata | "encrypted" | null>((resolve, reject) => {
      if (signal?.aborted) return resolve(null);
      abort = () => resolve(null);
      signal?.addEventListener("abort", abort, { once: true });
      const fail = () => reject(failed());
      timer = setTimeout(fail, 15_000);
      thread.onerror = (event) => {
        event.preventDefault();
        fail();
      };
      thread.onmessageerror = fail;
      thread.onmessage = ({ data }: MessageEvent<MetadataReply>) => {
        if (data?.kind === "ok") resolve(data.value);
        else if (data?.kind === "encrypted") resolve("encrypted");
        else if (data?.kind === "error" && data.code === "PDF_DATA_LIMIT_EXCEEDED") {
          reject(
            new VellumError(data.code, "PDF data exceeds the processing limit.", {
              details: data.details,
            }),
          );
        } else fail();
      };
      if (source instanceof Blob) {
        thread.postMessage(source);
      } else {
        // Transfer an exact copy. The host still owns the original, possibly a subarray.
        const owned =
          source instanceof ArrayBuffer ? source.slice(0) : new Uint8Array(source).buffer;
        thread.postMessage(owned, [owned]);
      }
    });
  } catch (error) {
    if (error instanceof VellumError) throw error;
    throw failed();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
    worker?.terminate();
  }
}
