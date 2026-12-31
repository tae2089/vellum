import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import type { Annotation } from "../../src/annotation-types.js";
import { encodeRawLatin1 } from "../../src/pdf-raw-latin1.js";
import type { SaveDocumentOptions } from "../../src/types.js";
import { listStoreAnnotations } from "../../src/worker/annotation-store-bridge.js";
import { bakeAnnotationsAndSave } from "../../src/worker/pdfium-annot-export.js";
import {
  clearImportedPdfAnnotations,
  getImportedPdfAnnotations,
} from "../../src/worker/pdfium-annot-sync.js";
import { preparePdfDocument } from "../../src/worker/pdfium-document.js";
import { loadPdfBytesHandle } from "../../src/worker/pdfium-page-ops.js";
import type { PdfiumModule, VellumCoreModule } from "../../src/worker/pdfium-types.js";

const WASM_DIR = resolve(import.meta.dirname, "../../assets/wasm");
export const HAS_DUAL_WASM =
  existsSync(resolve(WASM_DIR, "pdfium.mjs")) &&
  existsSync(resolve(WASM_DIR, "pdfium.wasm")) &&
  existsSync(resolve(WASM_DIR, "vellum_core.mjs")) &&
  existsSync(resolve(WASM_DIR, "vellum_core.wasm"));

/** One page of 612 x 792; `pageEntries` are added to its dictionary, `extraObjects` start at 5. */
export function buildMinimalPdf(extraObjects: string[] = [], pageEntries = ""): Uint8Array {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R${pageEntries} >>`,
    "<< /Length 2 >>\nstream\n()\nendstream",
    ...extraObjects,
  ];
  const header = "%PDF-1.4\n";
  const parts: string[] = [header];
  const offsets: number[] = [0];
  let cursor = header.length;
  objs.forEach((body, idx) => {
    const n = idx + 1;
    offsets[n] = cursor;
    const chunk = `${n} 0 obj\n${body}\nendobj\n`;
    parts.push(chunk);
    cursor += chunk.length;
  });
  const xrefOff = cursor;
  parts.push(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`);
  for (let i = 1; i <= objs.length; i++) {
    parts.push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  parts.push(
    `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /ID [<0102030405060708090A0B0C0D0E0F10> <0102030405060708090A0B0C0D0E0F10>] >>\nstartxref\n${xrefOff}\n%%EOF\n`,
  );
  return encodeRawLatin1(parts.join(""));
}

let cachedDualWasm: Promise<{ pdfium: PdfiumModule; core: VellumCoreModule }> | null = null;

export function loadDualWasm(): Promise<{ pdfium: PdfiumModule; core: VellumCoreModule }> {
  if (cachedDualWasm) return cachedDualWasm;
  cachedDualWasm = (async () => {
    const req = createRequire(import.meta.url);
    const pdfiumJsPath = resolve(WASM_DIR, "pdfium.js");
    const pdfiumCode = readFileSync(pdfiumJsPath, "utf8");
    const pdfium = await new Promise<PdfiumModule>((resolveMod, rejectMod) => {
      const moduleConfig: Record<string, unknown> = {
        wasmBinary: readFileSync(resolve(WASM_DIR, "pdfium.wasm")),
        onRuntimeInitialized() {
          resolveMod(moduleConfig as unknown as PdfiumModule);
        },
        onAbort: rejectMod,
      };
      const runner = vm.runInThisContext(
        `(function(Module, module, exports, require, __dirname, __filename) {\n${pdfiumCode}\n})`,
        { filename: pdfiumJsPath },
      ) as (...args: unknown[]) => void;
      runner(moduleConfig, undefined, undefined, req, WASM_DIR, pdfiumJsPath);
    });
    pdfium._FPDF_InitLibrary();

    const coreMod = await import(pathToFileURL(resolve(WASM_DIR, "vellum_core.mjs")).href);
    const { default: coreFactory } = coreMod as {
      default: (cfg: Record<string, unknown>) => Promise<VellumCoreModule>;
    };
    const core = await coreFactory({
      wasmBinary: readFileSync(resolve(WASM_DIR, "vellum_core.wasm")),
    });
    return { pdfium, core };
  })();
  return cachedDualWasm;
}

/** Opens `bytes` as the worker does, and returns its annotations and what saving `edit` of them gives. */
export async function reopenAndSave(
  bytes: Uint8Array,
  edit?: (annotations: Annotation[]) => Annotation[],
  password?: string,
  options: Partial<SaveDocumentOptions> = {},
): Promise<{ annotations: Annotation[]; saved: Uint8Array }> {
  const { pdfium, core } = await loadDualWasm();
  const handle = loadPdfBytesHandle(pdfium, bytes, password);
  let storeHandle = 0;
  try {
    const doc = preparePdfDocument(pdfium, handle, "sample.pdf", undefined, core, bytes);
    storeHandle = doc.storeHandle;
    const annotations = listStoreAnnotations(core, storeHandle);
    if (!edit) return { annotations, saved: bytes };
    const saved = bakeAnnotationsAndSave(
      pdfium,
      handle.docHandle,
      doc.info.pages,
      edit(annotations),
      { includeAnnotations: true, ...options },
      password,
      undefined,
      getImportedPdfAnnotations(storeHandle),
    );
    return { annotations, saved: new Uint8Array(saved) };
  } finally {
    if (storeHandle) {
      clearImportedPdfAnnotations(storeHandle);
      core._vellum_rs_store_destroy(storeHandle);
    }
    pdfium._FPDF_CloseDocument(handle.docHandle);
    pdfium._free(handle.dataPtr);
  }
}
