import type { VellumErrorCode } from "../errors.js";
import type { DocumentInfo, PageTextContent, SearchOptions, SearchResult } from "../types.js";

export type HwpWorkerRequest =
  | { id: number; type: "init"; wasmBaseUrl: string }
  | { id: number; type: "open"; bytes: ArrayBuffer; fileName: string; password?: string }
  | { id: number; type: "renderSvg"; pageIndex: number }
  | { id: number; type: "getPageText"; pageIndex: number }
  | { id: number; type: "search"; query: string; options?: SearchOptions }
  | { id: number; type: "close" };

export type HwpWorkerSuccessResponse =
  | { id: number; ok: true; type: "init"; engineVersion: string }
  | { id: number; ok: true; type: "open"; document: DocumentInfo }
  | { id: number; ok: true; type: "renderSvg"; svg: string }
  | { id: number; ok: true; type: "getPageText"; content: PageTextContent }
  | { id: number; ok: true; type: "search"; result: SearchResult }
  | { id: number; ok: true; type: "close" };

export interface HwpWorkerErrorResponse {
  id: number;
  ok: false;
  code: VellumErrorCode;
  message: string;
}

export type HwpWorkerResponse = HwpWorkerSuccessResponse | HwpWorkerErrorResponse;
