import type { RedactionRegion, RedactionResult } from "./annotation-types.js";
import { VellumError } from "./errors.js";
import type { PdfAConvertOptions } from "./pdfa-converter.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  PdfOptimizeOptions,
  PdfSignatureReport,
  SearchResult,
  SignatureVerifyOptions,
} from "./types.js";

export function assertEngineDocCurrent(
  isStale: () => boolean,
  getActiveAdapter: () => DocumentAdapter | null,
  expectedAdapter: DocumentAdapter | null,
  message: string,
): void {
  if (isStale() || getActiveAdapter() !== expectedAdapter) {
    throw new VellumError("PAGE_OPERATION_FAILED", message);
  }
}

export async function runGuardedEnginePageOp<K extends "deletePage" | "rotatePage" | "movePage">(
  adapter: DocumentAdapter,
  key: K,
  label: string,
  checkCurrent: (msg: string) => void,
  call: (adapter: DocumentAdapter, fn: NonNullable<DocumentAdapter[K]>) => Promise<DocumentInfo>,
): Promise<DocumentInfo> {
  const fn = adapter[key];
  if (!fn) throw new VellumError("PAGE_OPERATION_FAILED", `Active adapter lacks ${label}.`);
  const updated = await call(adapter, fn as NonNullable<DocumentAdapter[K]>);
  checkCurrent(`${label} discarded: active document changed.`);
  return updated;
}

export async function runGuardedMergeDocument(
  adapter: DocumentAdapter,
  resolveSource: () => Promise<{ bytes: Uint8Array; fileName: string }>,
  checkCurrent: (msg: string) => void,
): Promise<DocumentInfo> {
  const fn = adapter.mergeDocument;
  if (!fn) throw new VellumError("PAGE_OPERATION_FAILED", "Active adapter lacks PDF merging.");
  const resolved = await resolveSource();
  checkCurrent("Merge cancelled because the active document changed.");
  const merged = await fn.call(adapter, resolved.bytes, resolved.fileName);
  checkCurrent("Merge result discarded because the active document changed.");
  return merged;
}

export async function runGuardedRedactMatches(
  adapter: DocumentAdapter,
  search: () => Promise<SearchResult>,
  checkCurrent: (msg: string) => void,
  collect: (matches: SearchResult) => RedactionRegion[],
): Promise<RedactionResult> {
  const matches = await search();
  checkCurrent("Redaction cancelled because the active document changed.");
  const regions = collect(matches);
  if (regions.length === 0) return { pagesModified: 0, removedObjects: 0, appliedRegions: 0 };
  const fn = adapter.applyRedactions;
  if (!fn) throw new VellumError("PAGE_OPERATION_FAILED", "Active adapter lacks redaction.");
  return fn.call(adapter, regions);
}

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

export async function runEngineVerifySignatures(
  adapter: DocumentAdapter,
  trustedRootFingerprints?: string[],
  options?: SignatureVerifyOptions,
): Promise<PdfSignatureReport> {
  const opts = options ?? (trustedRootFingerprints ? { trustedRootFingerprints } : undefined);
  return adapter.verifySignatures
    ? adapter.verifySignatures(opts)
    : { hasSignatures: false, allValidStructure: false, signatures: [] };
}
