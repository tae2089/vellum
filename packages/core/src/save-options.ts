import { VellumError } from "./errors.js";
import type { SaveDocumentOptions } from "./types.js";

/** Office conversion does not implement the PDF worker's encryption option. */
export function assertSaveEncryptionSupported(options?: SaveDocumentOptions, isPdf = false) {
  if (options?.encryption && !isPdf) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Encrypted saving requires a PDF document.");
  }
}

/** Older JavaScript clients may still request metadata removal. Never silently save in that case. */
export function checkedSaveOptions(options?: SaveDocumentOptions): SaveDocumentOptions | undefined {
  if (!options || !("scrubMetadata" in options)) return withAnnotationDefaults(options);
  const { scrubMetadata, ...supported } = options;
  if (scrubMetadata === true) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Metadata removal on save is not supported.");
  }
  return withAnnotationDefaults(supported);
}

function withAnnotationDefaults(options?: SaveDocumentOptions) {
  if (options?.flatten === true && typeof options.includeAnnotations !== "boolean") {
    return { ...options, includeAnnotations: true };
  }
  return options;
}
