import { parseDocxArchive } from "../adapters/docx/docx-parser.js";
import { parseXlsxArchive } from "../adapters/xlsx/xlsx-parser.js";
import { toVellumError, type VellumErrorCode } from "../errors.js";

export type OfficeWorkerRequest =
  | { id: number; kind: "docx"; bytes: ArrayBuffer; fileName: string }
  | { id: number; kind: "xlsx"; bytes: ArrayBuffer; fileName: string };

export type OfficeWorkerResponse =
  | { id: number; ok: true; kind: "docx"; result: Awaited<ReturnType<typeof parseDocxArchive>> }
  | { id: number; ok: true; kind: "xlsx"; result: Awaited<ReturnType<typeof parseXlsxArchive>> }
  | { id: number; ok: false; code: VellumErrorCode; message: string };

interface WorkerGlobalLike {
  onmessage: ((event: MessageEvent<OfficeWorkerRequest>) => void) | null;
  postMessage: (message: OfficeWorkerResponse) => void;
}

const workerSelf = self as unknown as WorkerGlobalLike;

workerSelf.onmessage = async (event: MessageEvent<OfficeWorkerRequest>) => {
  const req = event.data;
  try {
    const bytes = new Uint8Array(req.bytes);
    if (req.kind === "docx") {
      const result = await parseDocxArchive(bytes, req.fileName);
      workerSelf.postMessage({ id: req.id, ok: true, kind: "docx", result });
      return;
    }
    const result = await parseXlsxArchive(bytes, req.fileName);
    workerSelf.postMessage({ id: req.id, ok: true, kind: "xlsx", result });
  } catch (err) {
    const vellumErr = toVellumError(err);
    workerSelf.postMessage({
      id: req.id,
      ok: false,
      code: vellumErr.code,
      message: vellumErr.message,
    });
  }
};
