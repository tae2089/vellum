import type {
  ApplyRedactionsOptions,
  RedactionRegion,
  RedactionResult,
} from "./annotation-types.js";
import { documentWarnings } from "./document-warnings.js";
import { VellumError } from "./errors.js";
import type { PdfSignOptions } from "./pdf-signing.js";
import type { PdfAConvertOptions } from "./pdfa-converter.js";
import { assertSaveEncryptionSupported, checkedSaveOptions } from "./save-options.js";
import type { SaveDocumentOptions } from "./save-types.js";
import { importBundled } from "./trusted-scripts.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  PageInfo,
  PageTextContent,
  PdfOptimizeOptions,
  PdfSignatureReport,
  SearchResult,
  SignatureVerifyOptions,
} from "./types.js";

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

export function mergeRedactionOptions(
  options: ApplyRedactionsOptions | undefined,
  engineOptions: Pick<
    EngineOptions,
    "preserveRedactionMetadata" | "blockOnRemainingRedactionLocations"
  >,
): ApplyRedactionsOptions | undefined {
  const preserveMetadata = options?.preserveMetadata ?? engineOptions.preserveRedactionMetadata;
  const blockOnRemainingLocations =
    options?.blockOnRemainingLocations ?? engineOptions.blockOnRemainingRedactionLocations;
  if (
    preserveMetadata === undefined &&
    blockOnRemainingLocations === undefined &&
    !options?.excludeRemainingTerms
  ) {
    return undefined;
  }
  return {
    ...(preserveMetadata !== undefined ? { preserveMetadata } : {}),
    ...(blockOnRemainingLocations !== undefined ? { blockOnRemainingLocations } : {}),
    ...(options?.excludeRemainingTerms
      ? { excludeRemainingTerms: options.excludeRemainingTerms }
      : {}),
  };
}

export function runEnginePageText(
  adapter: DocumentAdapter | null,
  pageInfo: PageInfo | undefined,
  pageIndex: number,
  opts?: { signal?: AbortSignal },
): Promise<PageTextContent> {
  if (!adapter) throw new VellumError("DOCUMENT_NOT_LOADED", "No document loaded.");
  if (adapter.getPageText) return adapter.getPageText(pageIndex, opts);
  return Promise.resolve({
    pageIndex,
    pageWidth: pageInfo?.width ?? 0,
    pageHeight: pageInfo?.height ?? 0,
    fullText: "",
    spans: [],
  });
}

export async function runEngineApplyRedactions(
  adapter: DocumentAdapter,
  regions: RedactionRegion[],
  options: ApplyRedactionsOptions | undefined,
  engineOptions: Pick<
    EngineOptions,
    "preserveRedactionMetadata" | "blockOnRemainingRedactionLocations"
  >,
): Promise<RedactionResult> {
  if (regions.length === 0) return { pagesModified: 0, removedObjects: 0, appliedRegions: 0 };
  const fn = adapter.applyRedactions;
  if (!fn) throw new VellumError("PAGE_OPERATION_FAILED", "Active adapter lacks redaction.");
  const opts = mergeRedactionOptions(options, engineOptions);
  return opts ? fn.call(adapter, regions, opts) : fn.call(adapter, regions);
}

export async function runGuardedRedactMatches(
  adapter: DocumentAdapter,
  search: () => Promise<SearchResult>,
  checkCurrent: (msg: string) => void,
  collect: (matches: SearchResult) => RedactionRegion[],
  options?: ApplyRedactionsOptions,
): Promise<RedactionResult> {
  const matches = await search();
  checkCurrent("Redaction cancelled because the active document changed.");
  const regions = collect(matches);
  if (regions.length === 0) return { pagesModified: 0, removedObjects: 0, appliedRegions: 0 };
  const fn = adapter.applyRedactions;
  if (!fn) throw new VellumError("PAGE_OPERATION_FAILED", "Active adapter lacks redaction.");
  return options ? fn.call(adapter, regions, options) : fn.call(adapter, regions);
}

type ScriptOptions = Pick<EngineOptions, "trustedTypesPolicy">;

export async function runEngineSignDocument(
  save: () => Promise<Uint8Array>,
  options: PdfSignOptions,
  { trustedTypesPolicy }: ScriptOptions,
) {
  const { signPdfBytes } = await importBundled(
    trustedTypesPolicy,
    import.meta.url,
    "./pdf-signing.js",
    () => import("./pdf-signing.js"),
  );
  return signPdfBytes(await save(), options);
}

export async function runEngineValidateCompliance(
  adapter: DocumentAdapter,
  { trustedTypesPolicy }: ScriptOptions = {},
) {
  if (adapter.validateCompliance) return adapter.validateCompliance();
  const save = adapter.saveDocument;
  if (!save) throw new Error("Active adapter cannot save documents.");
  const { validatePdfCompliance } = await importBundled(
    trustedTypesPolicy,
    import.meta.url,
    "./compliance.js",
    () => import("./compliance.js"),
  );
  return validatePdfCompliance(await save.call(adapter));
}

export async function runEngineOptimizeDocument(
  adapter: DocumentAdapter,
  options?: PdfOptimizeOptions,
  { trustedTypesPolicy }: ScriptOptions = {},
) {
  if (adapter.optimizeDocument) return adapter.optimizeDocument(options);
  const save = adapter.saveDocument;
  if (!save) throw new Error("Active adapter cannot save documents.");
  const { optimizePdfBytes } = await importBundled(
    trustedTypesPolicy,
    import.meta.url,
    "./pdf-optimizer.js",
    () => import("./pdf-optimizer.js"),
  );
  return optimizePdfBytes(await save.call(adapter), options);
}

export async function runEngineConvertToPdfA2b(
  adapter: DocumentAdapter,
  options?: PdfAConvertOptions,
  { trustedTypesPolicy }: ScriptOptions = {},
) {
  if (adapter.convertToPdfA2b) return adapter.convertToPdfA2b(options);
  const save = adapter.saveDocument;
  if (!save) throw new Error("Active adapter cannot save documents.");
  const { convertToPdfA2b } = await importBundled(
    trustedTypesPolicy,
    import.meta.url,
    "./pdfa-converter.js",
    () => import("./pdfa-converter.js"),
  );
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

export async function extractWithWarnings(
  extract: NonNullable<DocumentAdapter["extractPages"]>,
  indices: number[],
  options?: Pick<import("./save-types.js").SaveDocumentOptions, "encryption" | "removeSecurity">,
) {
  const warnings: string[] = [];
  const bytes = await extract(indices, (warning) => warnings.push(warning), options);
  return { bytes, warnings };
}

export function prepareEngineSaveOptions(
  options: SaveDocumentOptions | undefined,
  isPdf: boolean,
  defaultBlock: boolean | undefined,
  remainingRedactions: number,
): SaveDocumentOptions | undefined {
  const checked = checkedSaveOptions(options);
  assertSaveEncryptionSupported(checked, isPdf);
  const block = checked?.blockOnRemainingRedactionLocations ?? defaultBlock;
  if (block && remainingRedactions > 0) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Redacted information may still exist in unredacted document elements.",
    );
  }
  return checked;
}

/** Only the last successful extraction describes the copy just returned. */
export function applyExtractionWarnings(doc: DocumentInfo, warnings: string[]) {
  if (!warnings.length && !doc.warnings?.includes(documentWarnings.omittedPageLinks)) return false;
  const prior = doc.warnings?.filter((w) => w !== documentWarnings.omittedPageLinks) ?? [];
  doc.warnings = [...new Set([...prior, ...warnings])];
  return true;
}
