import type { AssetIntegrityMap } from "../asset-integrity.js";
import type { VellumErrorCode } from "../errors.js";
import type { DocumentInfo, PageTextContent, SearchOptions, SearchResult } from "../types.js";
import type { HwpEditOperation, HwpEditResult } from "./hwp-edit-ops.js";
import type { HwpExportOptions, HwpExportResult } from "./hwp-export-ops.js";

export type HwpWorkerRequest =
  | { id: number; type: "init"; wasmBaseUrl: string; assetIntegrity?: AssetIntegrityMap }
  | { id: number; type: "open"; bytes: ArrayBuffer; fileName: string; password?: string }
  | { id: number; type: "renderSvg"; pageIndex: number }
  | { id: number; type: "getPageText"; pageIndex: number }
  | { id: number; type: "search"; query: string; options?: SearchOptions }
  | { id: number; type: "edit"; command: HwpEditOperation }
  | { id: number; type: "export"; options: HwpExportOptions }
  | { id: number; type: "close" };

export type HwpWorkerSuccessResponse =
  | { id: number; ok: true; type: "init"; engineVersion: string }
  | { id: number; ok: true; type: "open"; document: DocumentInfo }
  | { id: number; ok: true; type: "renderSvg"; svg: string }
  | { id: number; ok: true; type: "getPageText"; content: PageTextContent }
  | { id: number; ok: true; type: "search"; result: SearchResult }
  | { id: number; ok: true; type: "edit"; result: HwpEditResult }
  | { id: number; ok: true; type: "export"; result: HwpExportResult }
  | { id: number; ok: true; type: "close" };

export interface HwpWorkerErrorResponse {
  id: number;
  ok: false;
  code: VellumErrorCode;
  message: string;
}

export type HwpWorkerResponse = HwpWorkerSuccessResponse | HwpWorkerErrorResponse;
