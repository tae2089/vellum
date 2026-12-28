import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import { encodeRawLatin1 } from "../../src/pdf-raw-latin1.js";
import type { PdfiumModule, VellumCoreModule } from "../../src/worker/pdfium-types.js";

const WASM_DIR = resolve(import.meta.dirname, "../../assets/wasm");

/** The WASM files are build products; without them the tests are skipped. */
export const HAS_WASM = ["pdfium.js", "pdfium.wasm", "vellum_core.mjs", "vellum_core.wasm"].every(
  (name) => existsSync(resolve(WASM_DIR, name)),
);

/** A one-page 500×600 PDF; the annotation dictionaries become objects 5, 6, … */
export function annotationPdf(annots: readonly string[], extra: readonly string[] = []) {
  const refs = annots.map((_, i) => `${5 + i} 0 R`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 600] /Contents 4 0 R /Annots [${refs}] >>`,
    "<< /Length 2 >>\nstream\n()\nendstream",
    ...annots,
    ...extra,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((at) => `${at} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(pdf);
}

let cached: Promise<{ pdfium: PdfiumModule; core: VellumCoreModule }> | null = null;

async function load() {
  const script = resolve(WASM_DIR, "pdfium.js");
  const pdfium = await new Promise<PdfiumModule>((done, fail) => {
    const config: Record<string, unknown> = {
      wasmBinary: readFileSync(resolve(WASM_DIR, "pdfium.wasm")),
      onRuntimeInitialized: () => done(config as unknown as PdfiumModule),
      onAbort: fail,
    };
    const run = vm.runInThisContext(
      `(function(Module, module, exports, require, __dirname, __filename) {\n${readFileSync(script, "utf8")}\n})`,
      { filename: script },
    ) as (...args: unknown[]) => void;
    run(config, undefined, undefined, createRequire(import.meta.url), WASM_DIR, script);
  });
  pdfium._FPDF_InitLibrary();
  const { default: factory } = (await import(
    pathToFileURL(resolve(WASM_DIR, "vellum_core.mjs")).href
  )) as { default: (config: Record<string, unknown>) => Promise<VellumCoreModule> };
  const core = await factory({ wasmBinary: readFileSync(resolve(WASM_DIR, "vellum_core.wasm")) });
  return { pdfium, core };
}

export function loadWasm() {
  cached ??= load();
  return cached;
}
