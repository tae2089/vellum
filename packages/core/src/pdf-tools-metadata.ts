import { type PdfAttachment, readPdfAttachments } from "./pdf-attachment-reader.js";
import { readLayerMetadata } from "./pdf-layer-reader.js";
import type { PdfLayer } from "./pdf-layers.js";
import { PdfToolObjects } from "./pdf-tool-objects.js";

export async function readPdfToolsMetadata(bytes: Uint8Array): Promise<{
  pdfLayers: PdfLayer[];
  pdfLayerLimitExceeded?: boolean;
  pdfAttachments: PdfAttachment[];
}> {
  const input = new PdfToolObjects(bytes);
  return {
    ...readLayerMetadata(input),
    pdfAttachments: await readPdfAttachments(input),
  };
}
