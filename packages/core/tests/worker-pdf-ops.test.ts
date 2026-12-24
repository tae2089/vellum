import { describe, expect, it, vi } from "vitest";
import {
  runWorkerConvertToPdfA2b,
  runWorkerOptimizeDocument,
  runWorkerValidateCompliance,
} from "../src/worker/pdf-worker-ops.js";
import type { VellumCoreModule } from "../src/worker/pdfium-types.js";
import {
  sendConvertToPdfA2b,
  sendOptimizeDocument,
  sendValidateCompliance,
  type WorkerSendFn,
} from "../src/worker/worker-client-ops.js";

function makeDupPdf(): Uint8Array {
  const body = "BT /F1 12 Tf 72 720 Td (Worker Offload) Tj ET";
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R >>\nendobj\n",
    `5 0 obj\n<< /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj\n`,
    `6 0 obj\n<< /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj\n`,
    "7 0 obj\n<< /Orphan (unused) >>\nendobj\n",
  ];
  let out = "%PDF-1.4\n";
  const offs = [0];
  for (const o of objs) {
    offs.push(out.length);
    out += o;
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

describe("Slice 30.2 Worker-offloaded PDF ops (#371)", () => {
  it("falls back to TS compliance when Rust WASM is null, and prefers Rust when present", () => {
    const pdf = makeDupPdf();
    const tsReport = runWorkerValidateCompliance(null, pdf);
    expect(tsReport.isPdfaCompliant).toBe(false);

    const fakeReport = { ...tsReport, isPdfaCompliant: true, pdfaPart: "2", pdfaConformance: "B" };
    // biome-ignore-start lint/style/useNamingConvention: mirrors Emscripten C/WASM export names
    const core = {
      HEAPU8: new Uint8Array(1024),
      _malloc: vi.fn(() => 64),
      _free: vi.fn(),
      _vellum_rs_validate_pdf_compliance: vi.fn(() => 512),
      _vellum_rs_free_string: vi.fn(),
      UTF8ToString: vi.fn(() => JSON.stringify(fakeReport)),
    } as unknown as VellumCoreModule;
    // biome-ignore-end lint/style/useNamingConvention: mirrors Emscripten C/WASM export names
    const rustReport = runWorkerValidateCompliance(core, pdf);
    expect(rustReport.isPdfaCompliant).toBe(true);
    expect(core._vellum_rs_validate_pdf_compliance).toHaveBeenCalledTimes(1);
  });

  it("optimizes and converts to PDF/A-2b returning transferable ArrayBuffers", () => {
    const pdf = makeDupPdf();
    const opt = runWorkerOptimizeDocument(pdf);
    expect(opt.pdfBytes).toBeInstanceOf(ArrayBuffer);
    expect(opt.removedObjectCount).toBe(1);
    expect(opt.deduplicatedStreamCount).toBe(1);

    const pdfa = runWorkerConvertToPdfA2b(pdf, { language: "ko-KR", ensureStructTree: true });
    expect(pdfa.pdfBytes).toBeInstanceOf(ArrayBuffer);
    expect(pdfa.part).toBe("2");
    expect(pdfa.conformance).toBe("B");
    expect(pdfa.report.isPdfaCompliant).toBe(true);
  });

  it("wires client RPC senders cleanly", async () => {
    const pdf = makeDupPdf();
    const opt = runWorkerOptimizeDocument(pdf);
    const pdfa = runWorkerConvertToPdfA2b(pdf);
    const send: WorkerSendFn = async (payload) => {
      if (payload.type === "validateCompliance") {
        return { id: 1, ok: true, type: "validateCompliance", report: pdfa.report };
      }
      if (payload.type === "optimizeDocument") {
        return { id: 2, ok: true, type: "optimizeDocument", ...opt };
      }
      return { id: 3, ok: true, type: "convertToPdfA2b", ...pdfa };
    };
    expect((await sendValidateCompliance(send)).isPdfaCompliant).toBe(true);
    expect((await sendOptimizeDocument(send)).removedObjectCount).toBe(1);
    expect((await sendConvertToPdfA2b(send)).conformance).toBe("B");
  });
});
