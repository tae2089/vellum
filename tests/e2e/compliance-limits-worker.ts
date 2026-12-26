import {
  type PdfComplianceReport,
  summarizePdfCompliance,
  validatePdfCompliance,
} from "../../packages/core/dist/compliance.js";
import { runWorkerValidateCompliance } from "../../packages/core/dist/worker/pdf-worker-ops.js";
import { PdfiumRuntime } from "../../packages/core/dist/worker/pdfium-runtime.js";
import { complianceFixture } from "./compliance-fixture.js";

interface Sample {
  dictionaryBytes: number;
  depth: number;
}

function attributes(depth: number): string {
  // The structure element is level 1, the layout attribute dictionary level 2.
  if (depth === 1) return "";
  let value = "0";
  for (let level = depth; level > 2; level--) {
    value = level % 2 === 0 ? `<< /Value ${value} >>` : `[${value}]`;
  }
  return `/A << /O /Layout /VellumSample ${value} >> `;
}

function sample({ dictionaryBytes, depth }: Sample): Uint8Array {
  const original = complianceFixture();
  if (!dictionaryBytes && depth === 1) return original;

  // The fixture has consecutive objects, ASCII-only streams and a classic xref.
  const source = new TextDecoder().decode(original);
  const objects = Array.from(source.matchAll(/^\d+ 0 obj\n([\s\S]*?)\nendobj$/gm), (m) => m[1]);
  const index = objects.findIndex((body) => body.startsWith("<< /Type /StructElem "));
  const element = objects[index];
  const alt = element.indexOf("/Alt ");
  if (alt < 0 || !element.endsWith(">>")) throw new Error("Missing fixture element");

  // Keep /Alt at the far end of the same dictionary. Its size includes both delimiters.
  const insert = dictionaryBytes ? " ".repeat(dictionaryBytes - element.length) : attributes(depth);
  objects[index] = element.slice(0, alt) + insert + element.slice(alt);
  let pdf = "%PDF-1.7\n";
  const rows = ["0000000000 65535 f \n"];
  for (const [i, body] of objects.entries()) {
    rows.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  const start = pdf.length;
  pdf += `xref\n0 ${rows.length}\n${rows.join("")}trailer\n<< /Size ${rows.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

function project(report: PdfComplianceReport) {
  const { checks, pdfa, pdfua, overall } = summarizePdfCompliance(report);
  return {
    checks: checks.map(({ code, status }) => [code, status]).sort(),
    profiles: [pdfa, pdfua, overall],
    legacy: [Number(report.isPdfaCompliant), Number(report.isPdfuaCompliant)],
  };
}

async function check({ wasm, samples }: { wasm: string; samples: Sample[] }) {
  const runtime = new PdfiumRuntime();
  await runtime.init(wasm);
  const core = runtime.getCore();
  if (!core || typeof core._vellum_rs_validate_pdf_compliance !== "function") {
    throw new Error("Native compliance checker unavailable");
  }
  // Validate the original bytes. PDFium's save-as-copy normalizes whitespace.
  return samples.map((options) => {
    const bytes = sample(options);
    return {
      ts: project(validatePdfCompliance(bytes)),
      worker: project(runWorkerValidateCompliance(core, bytes)),
    };
  });
}

export type LimitResults = Awaited<ReturnType<typeof check>>;

self.onmessage = async ({ data }: MessageEvent<Parameters<typeof check>[0]>) => {
  try {
    self.postMessage(await check(data));
  } catch {
    self.postMessage(null);
  }
};
