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

/** The same page with the annotation packed in an object stream and a cross-reference stream. */
export function objectStreamPdf(annot: string) {
  const content = `5 0 ${annot}`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 600] /Annots [5 0 R] >>",
  ];
  let pdf = "%PDF-1.5\n";
  const offsets: number[] = [];
  const add = (number: number, body: string) => {
    offsets[number] = pdf.length;
    pdf += `${number} 0 obj\n${body}\nendobj\n`;
  };
  objects.forEach((body, i) => {
    add(i + 1, body);
  });
  add(
    4,
    `<< /Type /ObjStm /N 1 /First 4 /Length ${content.length} >>\nstream\n${content}\nendstream`,
  );
  offsets[6] = pdf.length;
  // One row per object: type, four bytes of offset or stream number, two of generation or index.
  const row = (type: number, field: number, last: number) =>
    String.fromCharCode(type, 0, (field >> 16) & 255, (field >> 8) & 255, field & 255, 0, last);
  const table = [row(0, 0, 0), ...[1, 2, 3, 4].map((n) => row(1, offsets[n] ?? 0, 0))];
  table.push(row(2, 4, 0), row(1, offsets[6], 0));
  const rows = table.join("");
  pdf += `6 0 obj\n<< /Type /XRef /Size 7 /Root 1 0 R /W [1 4 2] /Length ${rows.length} >>\nstream\n${rows}\nendstream\nendobj\n`;
  pdf += `startxref\n${offsets[6]}\n%%EOF\n`;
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

/** One line of text on a 500×600 page with the given `/Rotate`. */
export function textPagePdf(rotate: number) {
  const text = "BT /F1 18 Tf 60 438 Td (Rotated page text) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 600] /Rotate ${rotate} /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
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
