export * from "./acroform-js.js";
export { DocxDocumentAdapter } from "./adapters/docx/docx-adapter.js";
export * from "./adapters/docx/docx-review.js";
export {
  applyDocxParagraphEdits,
  buildStoredZip,
  crc32,
  type DocxParagraphEdit,
  extractDocxParagraphTexts,
  repackageDocxZip,
  type StoredZipFile,
} from "./adapters/docx/docx-serializer.js";
export * from "./adapters/docx/docx-template.js";
export {
  EmailDocumentAdapter,
  type ParsedEmail,
  type ParsedEmailAttachment,
  parseEmailBytes,
} from "./adapters/email-adapter.js";
export * from "./adapters/extension-plugins.js";
export { HwpWasmDocumentAdapter } from "./adapters/hwp-adapter.js";
export { ImageDocumentAdapter } from "./adapters/image-adapter.js";
export {
  LazyDocumentAdapter,
  type LazyDocumentAdapterConfig,
} from "./adapters/lazy-adapter.js";
export { OfficeDocumentAdapter } from "./adapters/office-adapter.js";
export * from "./adapters/office-charts-omml.js";
export { PdfWasmDocumentAdapter } from "./adapters/pdf-wasm-adapter.js";
export { PptxDocumentAdapter } from "./adapters/pptx/pptx-adapter.js";
export {
  decodeTiffPageDescriptorAsync,
  isTiffMagic,
  parseTiffIfds,
  parseTiffIfdsAsync,
  TiffDocumentAdapter,
  type TiffPageData,
} from "./adapters/tiff-adapter.js";
export { XlsxDocumentAdapter } from "./adapters/xlsx/xlsx-adapter.js";
export * from "./annotation-image.js";
export { stickyNoteIconGeometry } from "./annotation-note-icon.js";
export { resolveStrokeWidthPt } from "./annotation-stroke.js";
export { layoutFreeText } from "./annotation-text-layout.js";
export type * from "./annotation-types.js";
export * from "./annotation-xfdf-filter.js";
export * from "./barcode-qr.js";
export {
  AnnotationCollabBridge,
  type AnnotationPermissionConfig,
  type AnnotationSyncEvent,
  type AnnotationSyncEventType,
  type AnnotationSyncPendingStatus,
  type AnnotationSyncTarget,
  type AnnotationSyncTransport,
  canCreateAnnotation,
  canEditAnnotation,
} from "./collaboration.js";
export * from "./collaboration-crdt.js";
export * from "./collaboration-presence.js";
export * from "./compliance.js";
export {
  type ContentEditCommand,
  ContentEditHistory,
  type ContentEditHistoryState,
} from "./content-edit-history.js";
export {
  DEFAULT_DISPLAY_NAME_MAX_LENGTH,
  sanitizeDisplayName,
  splitFileNameExtension,
} from "./display-name-policy.js";
export {
  diffPageTexts,
  diffRgbaBuffers,
  type PageTextDiffResult,
  type TextDiffKind,
  type TextDiffOp,
  type TextDiffOptions,
  type TextDiffUnit,
  type VisualDiffOptions,
  type VisualDiffResult,
} from "./document-diff.js";
export { DEFAULT_MAX_DOCUMENT_BYTES, resolveDocumentSource } from "./document-loader.js";
export * from "./document-resource-policy.js";
export { formatPdfFontWarning } from "./document-warnings.js";
export { VellumEngine } from "./engine.js";
export {
  formatDiagnosticSummary,
  toVellumError,
  type VellumDiagnosticSummary,
  VellumError,
  type VellumErrorCode,
  type VellumErrorOptions,
} from "./errors.js";
export {
  defaultWebFontLoader,
  extractSvgFontFamilies,
  type LoadedFontAsset,
  rewriteSvgWithWebFonts,
  WebFontLoader,
  type WebFontLoaderOptions,
  type WebFontLoadResult,
} from "./fonts/font-loader.js";
export {
  DEFAULT_KOREAN_FONT_PATTERNS,
  type FontFormat,
  type FontManifest,
  type FontManifestEntry,
  type FontMatchPattern,
  type FontMatchType,
  matchFontPattern,
  parseFontManifest,
  resolveFontMatch,
} from "./fonts/font-manifest.js";
export {
  appendAcroFormFieldsToPdf,
  FormBuilderController,
  type FormBuilderFieldType,
  type FormBuilderValidationIssue,
  type FormFieldDraft,
  validateFormFieldDrafts,
} from "./form-builder.js";
export { fallbackGraphemes, graphemes } from "./graphemes.js";
export {
  enMessages,
  formatErrorMessage,
  getMessages,
  koMessages,
  type VellumLocale,
  type VellumMessages,
  type VellumUiMessages,
} from "./i18n.js";
export { formatOfficeWarning } from "./i18n-warnings-ko.js";
export { createJpegStampCopy } from "./jpeg-stamp-copy.js";
export {
  calibrateScaleFromReference,
  computeMeasurementValue,
  exportMeasurementsJson,
  exportMeasurementsXfdf,
  formatMeasurement,
  importMeasurementsJson,
  type MeasurementItem,
  type MeasurementKind,
  type MeasurementPoint,
  type MeasurementScale,
  type MeasurementUnit,
  measureDistance,
  measurePerimeter,
  measurePolygonArea,
} from "./measurement.js";
export * from "./measurement-cad.js";
export { normalizeMeasurementIds } from "./measurement-identity.js";
export * from "./measurement-snap.js";
export * from "./media-annotations.js";
export {
  type DocumentOcrOptions,
  type DocumentOcrPageTask,
  type DocumentOcrReport,
  type MergeOcrOptions,
  mergeOcrWithPageText,
  type OcrPageFailure,
  type OcrPageInput,
  type OcrPageResult,
  type OcrProvider,
  type OcrWordBox,
  runDocumentOcr,
  runDocumentOcrWithReport,
  searchMergedPages,
} from "./ocr.js";
export {
  type Aes256SecurityEntries,
  aesCbcEncryptNoPad,
  aesCbcEncryptPkcs7,
  aesEcbEncryptBlock,
  buildAes256SecurityEntries,
  computeHash2B,
  deriveAes128ObjectKey,
} from "./pdf-aes-crypto.js";
export {
  extractPdfAttachments,
  formatAttachmentSize,
  listPdfAttachments,
  type PdfAttachment,
  type PdfAttachmentMeta,
} from "./pdf-attachments.js";
export * from "./pdf-bates-plan.js";
export * from "./pdf-bates-stamp.js";
export * from "./pdf-convert-extract.js";
export {
  bytesToHex,
  computeFileEncryptionKey,
  computeOwnerEntry,
  computePdfPermissionFlags,
  computeUserEntry,
  deriveObjectKey,
  md5Bytes,
  padPdfPassword,
  rc4Transform,
} from "./pdf-crypto.js";
export * from "./pdf-data-extract.js";
export { encryptPdfBytes, type PdfEncryptionResult } from "./pdf-encryption.js";
export * from "./pdf-encryption-inspect.js";
export { zlibDeflateSync } from "./pdf-flate.js";
export {
  isSafeImageDimensions,
  MAX_IMAGE_DECODED_BYTES,
  MAX_IMAGE_PIXELS,
  MAX_TOTAL_IMAGE_DECODED_BYTES,
} from "./pdf-flate-inflate.js";
export * from "./pdf-flatten-colors.js";
export { bilinearDownsample } from "./pdf-image-optimize.js";
export {
  applyPdfLayerVisibility,
  extractPdfLayers,
  type PdfLayer,
  PdfLayerController,
  type PdfLayerState,
  type PdfLayerWarning,
} from "./pdf-layers.js";
export * from "./pdf-metadata-client.js";
export {
  assertPdfUnencrypted,
  detectPdfEncryptionState,
  detectPdfEncryptionStateFromText,
  hasPdfByteToken,
  hasTrailerEncryptBytes,
  hasTrailerEncryptEntry,
  inspectPdfEncryptionState,
  isPdfEncryptedOrUnknown,
  type PdfEncryptEntry,
  type PdfEncryptionInspection,
  type PdfEncryptionState,
} from "./pdf-object-parser.js";
export { optimizePdfBytes, optimizePdfBytesAsync } from "./pdf-optimizer.js";
export * from "./pdf-pii-sanitize.js";
export * from "./pdf-pii-summary.js";
export { sha256Bytes, sha384Bytes, sha512Bytes } from "./pdf-sha.js";
export {
  type ExternalPdfSigner,
  type PdfSignOptions,
  type PdfSignResult,
  signPdfBytes,
} from "./pdf-signing.js";
export * from "./pdf-structure-edit.js";
export * from "./pdf-ua-tagger.js";
export {
  convertToPdfA2b,
  type PdfAConvertOptions,
  type PdfAConvertResult,
} from "./pdfa-converter.js";
export {
  countPendingRedactions,
  notifyPendingRedactions,
  type PendingRedactionExportKind,
  type PendingRedactionsEventDetail,
} from "./pending-redactions.js";
export {
  type ByteRangeSegment,
  type ProgressiveAvailabilityState,
  ProgressivePdfLoader,
  type ProgressivePdfLoaderOptions,
} from "./progressive-pdf-loader.js";
export * from "./random-access-loader.js";
export * from "./random-access-source.js";
export {
  isLinearizedPdfHeader,
  RangeChunkReader,
  type RangeChunkReaderInitResult,
  type RangeChunkReaderOptions,
  type RangeChunkReaderStats,
} from "./range-chunk-reader.js";
export * from "./redaction-verify.js";
export * from "./sandbox-protocol.js";
export {
  buildInvisibleOcrTextStream,
  exportSearchablePdf,
  LazyWasmOcrProvider,
  type LazyWasmOcrProviderOptions,
  type SearchablePdfOptions,
  type WasmOcrRuntime,
} from "./searchable-pdf.js";
export { hasRenderedSignature } from "./signature-appearance.js";
export {
  appendPadesLtvDssIncrement,
  enrichSignatureReportWithLtv,
  evaluateCertificateKeyStrength,
  type LtvEnrichOptions,
  type PadesLtvDssPayload,
  type RevocationCheckResult,
  type RevocationProvider,
  type TimestampDigestAlgorithm,
  type TimestampProvider,
  type TimestampToken,
} from "./signature-ltv.js";
export {
  type CompleteFieldOptions,
  type Pkcs7SignerHook,
  type Pkcs7SignRequest,
  type Pkcs7SignResult,
  type SignatureFieldType,
  type SignerField,
  type SignerRole,
  SignerWorkflowController,
  type SignerWorkflowListener,
  type SignerWorkflowSnapshot,
} from "./signer-workflow.js";
export {
  computeVisibleTiles,
  makeTileKey,
  shouldUseTiledRendering,
  type TileKey,
  TileLruCache,
  type TileRect,
  type TileScheduleOptions,
  type ViewportBounds,
} from "./tile-scheduler.js";
export { importBundled, type TrustedTypesPolicyLike } from "./trusted-scripts.js";
export type {
  DocumentAdapter,
  DocumentInfo,
  DocumentSource,
  EngineOptions,
  FormField,
  FormFieldType,
  LoadDocumentOptions,
  LoadedDocumentSource,
  LoadProgress,
  NormalizedRect,
  OutlineItem,
  PageInfo,
  PageLink,
  PageTextContent,
  PdfEncryptionAlgorithm,
  PdfEncryptionOptions,
  PdfEncryptionPermissions,
  PdfOptimizeOptions,
  PdfOptimizeResult,
  PdfSignatureInfo,
  PdfSignatureReport,
  RenderOptions,
  RevocationSource,
  RevocationStatus,
  Rotation,
  SaveDocumentOptions,
  SearchMatch,
  SearchOptions,
  SearchResult,
  SignatureTimestampInfo,
  TextSpan,
  ViewerState,
  X509CertificateInfo,
} from "./types.js";
export * from "./url-policy.js";
export * from "./worker/binary-wasm-bridge.js";
export * from "./worker/hwp-edit-ops.js";
export * from "./worker/hwp-export-ops.js";
export * from "./worker/office-wasm-bridge.js";
export { setOfficeWorkerIdleTimeout } from "./worker/office-worker-client.js";
export type {
  PdfTextObjectInfo,
  ReplaceTextObjectOptions,
  ReplaceTextObjectResult,
} from "./worker/pdfium-content-edit.js";
export * from "./worker/pdfium-fonts.js";
export {
  type PdfImageObjectInfo,
  reflowParagraphLines,
} from "./worker/pdfium-image-edit.js";
export { verifyAssetSha256 } from "./worker/pdfium-loader.js";
export {
  coalesceRequestedSegments,
  type ProgressiveOpenParams,
  ProgressivePdfSession,
  type ProgressivePdfStats,
} from "./worker/pdfium-progressive.js";
export * from "./worker/preload.js";
export type {
  WorkerErrorResponse,
  WorkerRequest,
  WorkerResponse,
  WorkerSuccessResponse,
} from "./worker/protocol.js";
export { PdfWorkerClient } from "./worker/worker-client.js";
export * from "./worker/worker-pool.js";
export * from "./xfa-dynamic.js";
export {
  detectXfaInPdf,
  parseXfaXml,
  type XfaDocumentResult,
  type XfaFieldItem,
  type XfaFieldType,
} from "./xfa-parser.js";
export * from "./xfa-writer.js";
export {
  decodeXmlEntities,
  decodeXmlNumericEntity,
} from "./xml-entities.js";
