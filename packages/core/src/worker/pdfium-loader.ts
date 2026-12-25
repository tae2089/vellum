import type { PdfiumModule, PdfiumModuleConfig, VellumCoreModule } from "./pdfium-types.js";

type VellumCoreFactory = (opts?: {
  locateFile?: (file: string) => string;
}) => Promise<VellumCoreModule>;

export async function loadPdfiumModule(wasmBaseUrl: string): Promise<PdfiumModule> {
  const scriptUrl = `${wasmBaseUrl}/pdfium.js`;
  const res = await fetch(scriptUrl);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} while fetching ${scriptUrl}`);
  }
  const scriptText = await res.text();

  return new Promise<PdfiumModule>((resolve, reject) => {
    let moduleRef: PdfiumModuleConfig | null = null;
    const config: PdfiumModuleConfig = {
      locateFile: (file: string) => `${wasmBaseUrl}/${file}`,
      onRuntimeInitialized: () => {
        const initialized = moduleRef as unknown as PdfiumModule;
        initialized._FPDF_InitLibrary();
        resolve(initialized);
      },
      onAbort: (reason: unknown) => {
        reject(new Error(`PDFium WASM aborted: ${String(reason)}`));
      },
    };
    moduleRef = config;
    try {
      const runner = new Function("Module", scriptText) as (mod: PdfiumModuleConfig) => void;
      runner(config);
    } catch (err) {
      reject(err);
    }
  });
}

export async function loadVellumCoreModule(wasmBaseUrl: string): Promise<VellumCoreModule> {
  const entryUrl = `${wasmBaseUrl}/vellum_core.mjs`;
  const imported = (await import(/* @vite-ignore */ entryUrl)) as { default: VellumCoreFactory };
  return imported.default({ locateFile: (file: string) => `${wasmBaseUrl}/${file}` });
}
