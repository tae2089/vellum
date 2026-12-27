import { VellumError } from "./errors.js";
import type { DocumentAdapter } from "./types.js";

/**
 * Exports XFDF from the active adapter, throwing `VellumError` on adapter failures
 * or empty output when stored annotations exist (#1283).
 */
export async function exportEngineXfdf(adapter: DocumentAdapter): Promise<string> {
  if (!adapter.exportXfdf) return "";
  let xml: string;
  try {
    xml = await adapter.exportXfdf();
  } catch (err) {
    if (err instanceof VellumError) throw err;
    throw new VellumError("ANNOTATION_FAILED", "Failed to export annotations as XFDF.", {
      cause: err,
    });
  }
  if (!xml.trim()) {
    const existing = await adapter.listAnnotations?.();
    if (existing && existing.length > 0) {
      throw new VellumError(
        "ANNOTATION_FAILED",
        "XFDF export returned empty output despite existing annotations.",
      );
    }
  }
  return xml;
}
