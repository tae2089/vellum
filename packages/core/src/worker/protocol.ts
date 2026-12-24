import type { VellumErrorCode } from "../errors.js";
import type {
  DocumentInfo,
  PageTextContent,
  Rotation,
  SearchOptions,
  SearchResult,
} from "../types.js";

export type WorkerRequest =
  | { id: number; type: "init"; wasmBaseUrl: string }
  | { id: number; type: "open"; bytes: ArrayBuffer; fileName: string; password?: string }
  | {
      id: number;
      type: "render";
      pageIndex: number;
      pixelWidth: number;
      pixelHeight: number;
      rotation: Rotation;
    }
  | { id: number; type: "getPageText"; pageIndex: number }
  | { id: number; type: "search"; query: string; options?: SearchOptions }
  | { id: number; type: "exportXfdf" }
  | { id: number; type: "close" };

export type WorkerSuccessResponse =
  | { id: number; ok: true; type: "init"; engineVersion: string }
  | { id: number; ok: true; type: "open"; document: DocumentInfo }
  | { id: number; ok: true; type: "render"; width: number; height: number; pixels: ArrayBuffer }
  | { id: number; ok: true; type: "getPageText"; content: PageTextContent }
  | { id: number; ok: true; type: "search"; result: SearchResult }
  | { id: number; ok: true; type: "exportXfdf"; xfdf: string }
  | { id: number; ok: true; type: "close" };

export interface WorkerErrorResponse {
  id: number;
  ok: false;
  code: VellumErrorCode;
  message: string;
}

export type WorkerResponse = WorkerSuccessResponse | WorkerErrorResponse;
