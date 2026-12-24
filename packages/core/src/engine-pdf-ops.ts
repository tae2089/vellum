import type { PdfAConvertOptions } from "./pdfa-converter.js";
import type { DocumentAdapter, PdfOptimizeOptions } from "./types.js";

export async function runEngineValidateCompliance(adapter: DocumentAdapter) {
  if (adapter.validateCompliance) return adapter.validateCompliance();
  const save = adapter.saveDocument;
  if (!save) throw new Error("Active adapter cannot save documents.");
  const { validatePdfCompliance } = await import("./compliance.js");
  return validatePdfCompliance(await save.call(adapter));
}

export async function runEngineOptimizeDocument(
  adapter: DocumentAdapter,
  options?: PdfOptimizeOptions,
) {
  if (adapter.optimizeDocument) return adapter.optimizeDocument(options);
  const save = adapter.saveDocument;
  if (!save) throw new Error("Active adapter cannot save documents.");
  const { optimizePdfBytes } = await import("./pdf-optimizer.js");
  return optimizePdfBytes(await save.call(adapter), options);
}

export async function runEngineConvertToPdfA2b(
  adapter: DocumentAdapter,
  options?: PdfAConvertOptions,
) {
  if (adapter.convertToPdfA2b) return adapter.convertToPdfA2b(options);
  const save = adapter.saveDocument;
  if (!save) throw new Error("Active adapter cannot save documents.");
  const { convertToPdfA2b } = await import("./pdfa-converter.js");
  return convertToPdfA2b(await save.call(adapter), options);
}
