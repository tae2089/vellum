import { decodeRawLatin1, encodeRawLatin1 } from "../../src/pdf-raw-latin1.js";
import { resolveLatestPdfTrailer } from "../../src/pdf-trailer-resolve.js";

/**
 * Overwrites the trailer `/ID` hex digits (ISO 32000-1 §14.4) with `F`, keeping every offset.
 * PDFium draws a random `/ID` on each save, so a short hex search term such as `0053` can turn
 * up in it by chance. All other bytes stay as saved, so a real leak is still found. `/ID` is
 * optional; a file without one is returned unchanged.
 */
export function maskPdfFileId(pdfBytes: Uint8Array): Uint8Array {
  const id = resolveLatestPdfTrailer(pdfBytes)?.idRaw;
  if (!id) return pdfBytes;
  const raw = decodeRawLatin1(pdfBytes);
  const at = raw.lastIndexOf(id);
  if (at < 0) throw new Error("Trailer /ID was not found in the saved PDF bytes");
  const masked = id.replace(/[0-9A-Fa-f]/g, "F");
  return encodeRawLatin1(raw.slice(0, at) + masked + raw.slice(at + id.length));
}
