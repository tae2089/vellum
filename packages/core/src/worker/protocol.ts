import type {
  Annotation,
  AnnotationHistoryState,
  ApplyRedactionsOptions,
  RedactionRegion,
  RedactionResult,
} from "../annotation-types.js";
import type { AssetIntegrityMap } from "../asset-integrity.js";
import type { PdfComplianceReport } from "../compliance.js";
import type { VellumErrorCode } from "../errors.js";
import type { FontIntegrity } from "../fonts/font-integrity.js";
import type { FormFieldDraft } from "../form-builder.js";
import type { PdfAConvertOptions } from "../pdfa-converter.js";
import type {
  DocumentInfo,
  FormField,
  PageLink,
  PageTextContent,
  PdfOptimizeOptions,
  PdfSignatureReport,
  Rotation,
  SaveDocumentOptions,
  SearchOptions,
  SearchResult,
  SignatureVerifyOptions,
} from "../types.js";
import type {
  PdfTextObjectInfo,
  ReplaceTextObjectOptions,
  ReplaceTextObjectResult,
} from "./pdfium-content-edit.js";
import type { ProgressivePdfStats } from "./pdfium-progressive.js";
import type { TileRenderRequest } from "./pdfium-tile.js";

export type WorkerRequest =
  | {
      id: number;
      type: "init";
      wasmBaseUrl: string;
      assetIntegrity?: AssetIntegrityMap;
      customFontUrl?: string;
      fontIntegrity?: FontIntegrity;
      fontFetchTimeoutMs?: number;
    }
  | { id: number; type: "open"; bytes: ArrayBuffer; fileName: string; password?: string }
  | {
      id: number;
      type: "openProgressive";
      url: string;
      blob?: Blob;
      fileName?: string;
      password?: string;
      chunkSize?: number;
      maxDocumentBytes?: number;
      maxInMemoryBytes?: number;
      headers?: Record<string, string>;
      credentials?: RequestCredentials;
    }
  | { id: number; type: "getProgressiveStats" }
  | {
      id: number;
      type: "render";
      hideOverlayText?: boolean;
      pageIndex: number;
      pixelWidth: number;
      pixelHeight: number;
      rotation: Rotation;
    }
  | ({ id: number; type: "renderTile" } & TileRenderRequest)
  | { id: number; type: "getPageText"; pageIndex: number }
  | { id: number; type: "search"; query: string; options?: SearchOptions }
  | { id: number; type: "clearSearchIndex" }
  | { id: number; type: "addAnnotation"; annotation: Annotation }
  | { id: number; type: "removeAnnotation"; annotationId: string }
  | { id: number; type: "updateAnnotation"; annotation: Annotation }
  | { id: number; type: "clearAnnotations" }
  | { id: number; type: "listAnnotations"; order?: "workspace" }
  | { id: number; type: "undo" }
  | { id: number; type: "redo" }
  | { id: number; type: "getHistoryState" }
  | { id: number; type: "exportXfdf" }
  | { id: number; type: "importXfdf"; xfdf: string; mode?: "merge" | "replace" }
  | { id: number; type: "exportAnnotationsJson" }
  | { id: number; type: "deletePage"; pageIndex: number }
  | { id: number; type: "rotatePage"; pageIndex: number; deltaDegrees: 90 | 180 | 270 }
  | { id: number; type: "movePage"; fromIndex: number; toIndex: number }
  | { id: number; type: "mergeDocument"; bytes: ArrayBuffer; fileName?: string }
  | { id: number; type: "saveDocument"; options?: SaveDocumentOptions }
  | {
      id: number;
      type: "applyRedactions";
      regions: RedactionRegion[];
      options?: ApplyRedactionsOptions;
    }
  | { id: number; type: "getFormFields"; pageIndex: number }
  | {
      id: number;
      type: "setFormFieldValue";
      pageIndex: number;
      annotIndex: number;
      value: string | boolean;
    }
  | { id: number; type: "createFormField"; draft: FormFieldDraft }
  | { id: number; type: "getTextObjects"; pageIndex: number }
  | {
      id: number;
      type: "replaceTextObject";
      pageIndex: number;
      objectIndex: number;
      newText: string;
      options?: ReplaceTextObjectOptions;
    }
  | { id: number; type: "getPageLinks"; pageIndex: number }
  | {
      id: number;
      type: "extractPages";
      pageIndices: number[];
      options?: Pick<SaveDocumentOptions, "encryption" | "removeSecurity">;
    }
  | {
      id: number;
      type: "setRedactionSecurityState";
      removedSecurity?: import("../annotation-types.js").RedactionRemovedSecurityInfo | null;
      hadOriginalSignatures?: boolean;
    }
  | { id: number; type: "setLayerVisibility"; hiddenObjNums: number[] }
  | { id: number; type: "verifySignatures"; options?: SignatureVerifyOptions }
  | { id: number; type: "validateCompliance" }
  | { id: number; type: "optimizeDocument"; options?: PdfOptimizeOptions }
  | { id: number; type: "convertToPdfA2b"; options?: PdfAConvertOptions }
  | { id: number; type: "close" };

export type WorkerSuccessResponse =
  | { id: number; ok: true; type: "init"; engineVersion: string }
  | { id: number; ok: true; type: "open"; document: DocumentInfo }
  | {
      id: number;
      ok: true;
      type: "openProgressive";
      document: DocumentInfo;
      stats: ProgressivePdfStats;
    }
  | { id: number; ok: true; type: "getProgressiveStats"; stats: ProgressivePdfStats | null }
  | { id: number; ok: true; type: "render"; width: number; height: number; pixels: ArrayBuffer }
  | { id: number; ok: true; type: "renderTile"; width: number; height: number; pixels: ArrayBuffer }
  | { id: number; ok: true; type: "getPageText"; content: PageTextContent }
  | { id: number; ok: true; type: "search"; result: SearchResult }
  | { id: number; ok: true; type: "clearSearchIndex" }
  | { id: number; ok: true; type: "addAnnotation"; annotationId: string }
  | { id: number; ok: true; type: "removeAnnotation"; changed: boolean }
  | { id: number; ok: true; type: "updateAnnotation"; changed: boolean }
  | { id: number; ok: true; type: "clearAnnotations"; changed: boolean }
  | {
      id: number;
      ok: true;
      type: "listAnnotations";
      annotations: Annotation[];
      renderedSignatureIds?: string[];
    }
  | { id: number; ok: true; type: "undo"; changed: boolean }
  | { id: number; ok: true; type: "redo"; changed: boolean }
  | { id: number; ok: true; type: "getHistoryState"; history: AnnotationHistoryState }
  | { id: number; ok: true; type: "exportXfdf"; xfdf: string }
  | { id: number; ok: true; type: "importXfdf"; count: number }
  | { id: number; ok: true; type: "exportAnnotationsJson"; json: string }
  | { id: number; ok: true; type: "pageOp"; document: DocumentInfo }
  | { id: number; ok: true; type: "saveDocument"; pdfBytes: ArrayBuffer }
  | { id: number; ok: true; type: "applyRedactions"; result: RedactionResult }
  | { id: number; ok: true; type: "getFormFields"; fields: FormField[] }
  | { id: number; ok: true; type: "setFormFieldValue"; updated: boolean }
  | { id: number; ok: true; type: "createFormField"; annotIndex: number }
  | { id: number; ok: true; type: "getTextObjects"; objects: PdfTextObjectInfo[] }
  | { id: number; ok: true; type: "replaceTextObject"; result: ReplaceTextObjectResult }
  | { id: number; ok: true; type: "getPageLinks"; links: PageLink[] }
  | { id: number; ok: true; type: "extractPages"; pdfBytes: ArrayBuffer; omittedLinks?: boolean }
  | { id: number; ok: true; type: "setRedactionSecurityState" }
  | { id: number; ok: true; type: "setLayerVisibility" }
  | { id: number; ok: true; type: "verifySignatures"; report: PdfSignatureReport }
  | { id: number; ok: true; type: "validateCompliance"; report: PdfComplianceReport }
  | {
      id: number;
      ok: true;
      type: "optimizeDocument";
      pdfBytes: ArrayBuffer;
      originalSize: number;
      optimizedSize: number;
      removedObjectCount: number;
      deduplicatedStreamCount: number;
      linearized: boolean;
    }
  | {
      id: number;
      ok: true;
      type: "convertToPdfA2b";
      pdfBytes: ArrayBuffer;
      part: "2";
      conformance: "B";
      language: string;
      strippedEncrypt: boolean;
      strippedActionsCount: number;
      report: PdfComplianceReport;
    }
  | { id: number; ok: true; type: "close" };

export interface WorkerErrorResponse {
  id: number;
  ok: false;
  code: VellumErrorCode;
  message: string;
  details?: {
    sizeBytes?: number;
    maxDocumentBytes?: number;
    maxRangeBytes?: number;
    requiresAllowBreakingSignatures?: string;
    requiresOwnerPasswordDecision?: string;
    algorithm?: string;
    permissionFlags?: string;
    hasRestrictions?: string;
  };
}

export type WorkerResponse = WorkerSuccessResponse | WorkerErrorResponse;
