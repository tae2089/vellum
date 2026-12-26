import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { extractPdfAttachments } from "../src/pdf-attachments.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { extractPdfLayers } from "../src/pdf-layers.js";
import { optimizePdfBytesAsync } from "../src/pdf-optimizer.js";
import { detectPiiInPages, sanitizePdfDocument } from "../src/pdf-pii-sanitize.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { applyPdfRedactions } from "../src/worker/pdfium-redaction.js";
import { scrubRedactedSideCopies } from "../src/worker/pdfium-redaction-metadata.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

const Dirname = dirname(fileURLToPath(import.meta.url));
const WASM_JS = resolve(Dirname, "../assets/wasm/pdfium.js");
const WASM_BIN = resolve(Dirname, "../assets/wasm/pdfium.wasm");
const hasPdfiumWasm = existsSync(WASM_JS) && existsSync(WASM_BIN);

function buildPdf(objs: string[], trailerExtra = ""): Uint8Array {
  let out = "%PDF-1.7\n";
  const offs = [0];
  for (const o of objs) {
    offs.push(out.length);
    out += o;
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) {
    out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R ${trailerExtra}>>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(out);
}

function buildPdfWithBinaryObjs(objs: Array<{ id: number; bytes: Uint8Array }>): Uint8Array {
  const chunks: Uint8Array[] = [encodeRawLatin1("%PDF-1.7\n")];
  let cursor = chunks[0]?.byteLength ?? 0;
  const offs = new Map<number, number>();
  let maxId = 0;
  for (const o of objs) {
    maxId = Math.max(maxId, o.id);
    offs.set(o.id, cursor);
    chunks.push(o.bytes);
    cursor += o.bytes.byteLength;
  }
  const xrefOff = cursor;
  let xref = `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= maxId; i++) {
    const off = offs.get(i);
    xref +=
      off === undefined ? "0000000000 65535 f \n" : `${String(off).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  chunks.push(encodeRawLatin1(xref));
  const out = new Uint8Array(cursor + xref.length);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.byteLength;
  }
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

// biome-ignore lint/style/useNamingConvention: Emscripten export
type InitPdfiumMod = PdfiumModule & { _FPDF_InitLibrary: () => void };

async function loadPdfium(): Promise<InitPdfiumMod> {
  const script = readFileSync(WASM_JS, "utf8");
  const wasmBinary = readFileSync(WASM_BIN);
  return new Promise((res) => {
    const mod: Record<string, unknown> = {
      wasmBinary,
      onRuntimeInitialized: () => res(mod as unknown as InitPdfiumMod),
    };
    new Function("Module", "require", "__dirname", "__filename", script)(
      mod,
      () => ({}),
      dirname(WASM_JS),
      WASM_JS,
    );
  });
}

describe("PR 7B — Redaction, /ObjStm, PII normalization, optimizer cap, sanitize & Alt-text", () => {
  it("#887 extracts attachments & OCG layers stored inside compressed /ObjStm", async () => {
    const attData = encodeRawLatin1("synthetic attachment payload");
    const ocgBody = "<< /Type /OCG /Name (LayerOne) >>\n";
    const filespecBody = "<< /Type /Filespec /F (demo.txt) /EF << /F 4 0 R >> >>\n";
    const header = `5 0 6 ${ocgBody.length} `;
    const rawStm = encodeRawLatin1(header + ocgBody + filespecBody);
    const compressed = zlibDeflateSync(rawStm);
    const stmObj = concat([
      encodeRawLatin1(
        `7 0 obj\n<< /Type /ObjStm /N 2 /First ${header.length} /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
      ),
      compressed,
      encodeRawLatin1("\nendstream\nendobj\n"),
    ]);
    const pdf = buildPdfWithBinaryObjs([
      {
        id: 1,
        bytes: encodeRawLatin1(
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(demo.txt) 6 0 R] >> >> /OCProperties << /OCGs [5 0 R] /D << /BaseState /ON >> >> >>\nendobj\n",
        ),
      },
      {
        id: 2,
        bytes: encodeRawLatin1("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"),
      },
      {
        id: 3,
        bytes: encodeRawLatin1(
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n",
        ),
      },
      {
        id: 4,
        bytes: concat([
          encodeRawLatin1(
            `4 0 obj\n<< /Type /EmbeddedFile /Subtype /text#2Fplain /Length ${attData.byteLength} >>\nstream\n`,
          ),
          attData,
          encodeRawLatin1("\nendstream\nendobj\n"),
        ]),
      },
      { id: 7, bytes: stmObj },
    ]);

    const layers = extractPdfLayers(pdf);
    expect(layers).toEqual([{ id: "ocg-5", name: "LayerOne", visible: true, objNum: 5 }]);
    const attachments = await extractPdfAttachments(pdf);
    expect(attachments).toHaveLength(1);
    expect(attachments[0]?.fileName).toBe("demo.txt");
    expect(decodeRawLatin1(attachments[0]?.data ?? new Uint8Array())).toBe(
      "synthetic attachment payload",
    );
  });

  it("#957 detects parenthesized, representative, 0505, spaced, en-dash & fullwidth PII and masks RRN by digit count", () => {
    const text = [
      "(02)123-4567",
      "02)123-4567",
      "1588-1234",
      "0505-123-4567",
      "010 - 1234 - 5678",
      "010\u20131234\u20135678",
      "900101\u20131234567",
      "\uFF19\uFF10\uFF10\uFF11\uFF10\uFF11-1234567",
      "9001011234567",
    ].join("\n");
    const matches = detectPiiInPages([{ pageIndex: 0, text }]);
    const phones = matches.filter((m) => m.category === "phone");
    const rrns = matches.filter((m) => m.category === "kr-rrn");
    expect(phones.length).toBeGreaterThanOrEqual(6);
    expect(rrns).toHaveLength(3);
    // All RRN masks must reveal exactly 7 digits (no extra digit leaked when unhyphenated).
    for (const r of rrns) {
      const revealedDigits = r.maskedPreview.replace(/[^0-9\uFF10-\uFF19]/g, "");
      expect(revealedDigits.length).toBe(7);
      expect(r.maskedPreview.endsWith("******")).toBe(true);
    }
  });

  it("#959 skips PDF literal/hex strings when verifying sanitized output", () => {
    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /OpenAction 5 0 R /Outlines 4 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Annots [6 0 R] >>\nendobj\n",
      "4 0 obj\n<< /Type /Outlines /Title (Guide to Node/JS) >>\nendobj\n",
      "5 0 obj\n<< /S /JavaScript /JS (app.alert\\(1\\)) >>\nendobj\n",
      "6 0 obj\n<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] /A << /S /URI /URI (https://x.kr/AA/1) >> >>\nendobj\n",
    ]);
    const res = sanitizePdfDocument(pdf, { categories: ["javascript", "actions"] });
    expect(decodeRawLatin1(res.bytes)).toContain("Guide to Node/JS");
    expect(decodeRawLatin1(res.bytes)).toContain("https://x.kr/AA/1");
    expect(decodeRawLatin1(res.bytes)).not.toContain("/OpenAction");
  });

  it("#960 matches Alt-text tokens on word boundaries so redacting '10' keeps 'Sales chart 2010 total'", () => {
    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /StructParents 4 0 R >>\nendobj\n",
      "4 0 obj\n<< /Type /StructElem /S /Figure /Alt (Sales chart 2010 total) >>\nendobj\n",
    ]);
    const kept = scrubRedactedSideCopies(pdf, ["10"]);
    expect(kept.scrubbedAltCount).toBe(0);
    expect(decodeRawLatin1(kept.bytes)).toContain("Sales chart 2010 total");

    const scrubbed = scrubRedactedSideCopies(pdf, ["2010"]);
    expect(scrubbed.scrubbedAltCount).toBe(1);
    expect(decodeRawLatin1(scrubbed.bytes)).not.toContain("Sales chart 2010 total");
    expect(scrubbed.warnings.some((w) => w.includes("Scrubbed 1 accessibility"))).toBe(true);
  });

  it("#958 distinguishes per-image vs cumulative decompression budget warnings and supports option overrides", async () => {
    const makeImg = (id: number, w: number, h: number) => {
      const raw = new Uint8Array(w * h * 3);
      for (let i = 0; i < raw.length; i++) raw[i] = (i * 37 + id * 13) & 0xff;
      const comp = zlibDeflateSync(raw);
      return {
        id,
        bytes: concat([
          encodeRawLatin1(
            `${id} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /FlateDecode /Length ${comp.byteLength} >>\nstream\n`,
          ),
          comp,
          encodeRawLatin1("\nendstream\nendobj\n"),
        ]),
      };
    };
    const drawing = "q 10 0 0 10 0 0 cm /Im1 Do Q q 10 0 0 10 20 0 cm /Im2 Do Q";
    const pdf = buildPdfWithBinaryObjs([
      { id: 1, bytes: encodeRawLatin1("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n") },
      {
        id: 2,
        bytes: encodeRawLatin1("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"),
      },
      {
        id: 3,
        bytes: encodeRawLatin1(
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 600] /Resources << /XObject << /Im1 4 0 R /Im2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n",
        ),
      },
      makeImg(4, 120, 120),
      makeImg(5, 120, 120),
      {
        id: 6,
        bytes: encodeRawLatin1(
          `6 0 obj\n<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream\nendobj\n`,
        ),
      },
    ]);
    // With tight cumulative budget enough for only 1 image (120*120*3 = 43200 bytes)
    const tight = await optimizePdfBytesAsync(pdf, {
      downsampleDpi: 72,
      maxTotalInflateBytes: 50_000,
    });
    expect(tight.warnings?.some((w) => w.includes("cumulative decompression budget"))).toBe(true);

    // With per-image limit below 1 image size
    const perImg = await optimizePdfBytesAsync(pdf, {
      downsampleDpi: 72,
      maxImageInflateBytes: 10_000,
    });
    expect(perImg.warnings?.some((w) => w.includes("per-image limit"))).toBe(true);
  });

  it.skipIf(!hasPdfiumWasm)(
    "#878 preserves z-order and clip path when redacting inside a clipped Form XObject (real PDFium WASM)",
    async () => {
      const formStream = "0 0 1 rg 0 0 200 200 re f BT /F1 12 Tf 10 150 Td (SECRET) Tj ET";
      const pageStream = "q 0 0 100 200 re W n /Fm1 Do Q 1 0 0 rg 20 20 50 50 re f";
      const pdf = buildPdf([
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /XObject << /Fm1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
        `4 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 200 200] /Resources << /Font << /F1 6 0 R >> >> /Length ${formStream.length} >>\nstream\n${formStream}\nendstream\nendobj\n`,
        `5 0 obj\n<< /Length ${pageStream.length} >>\nstream\n${pageStream}\nendstream\nendobj\n`,
        "6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
      ]);

      const pdfium = await loadPdfium();
      pdfium._FPDF_InitLibrary();
      const ptr = pdfium._malloc(pdf.byteLength);
      pdfium.HEAPU8.set(pdf, ptr);
      const doc = pdfium._FPDF_LoadMemDocument(ptr, pdf.byteLength, 0);
      expect(doc).toBeGreaterThan(0);

      // Redact SECRET near top (y = 140..170 in 200pt tall page -> normalized top = 0.15, height = 0.15)
      const res = applyPdfRedactions(
        pdfium,
        doc,
        [{ pageIndex: 0, width: 200, height: 200, rotation: 0 }],
        [{ pageIndex: 0, rect: { x: 0.02, y: 0.15, width: 0.45, height: 0.15 } }],
      );
      expect(res.pagesModified).toBe(1);

      // Render 200x200 BGRA and verify:
      // 1. x=150, y=100 (outside clip [0..100]) must stay white (NOT blue!)
      // 2. x=45, y=155 (inside red foreground rect [20..70, bottom 20..70]) must stay red (NOT covered by blue!)
      const page = pdfium._FPDF_LoadPage(doc, 0);
      const buf = pdfium._malloc(200 * 200 * 4);
      const bmp = pdfium._FPDFBitmap_CreateEx(200, 200, 4, buf, 200 * 4);
      pdfium._FPDFBitmap_FillRect(bmp, 0, 0, 200, 200, 0xffffffff);
      pdfium._FPDF_RenderPageBitmap(bmp, page, 0, 0, 200, 200, 0, 0);

      const px = (x: number, y: number) => {
        const idx = buf + (y * 200 + x) * 4;
        return {
          b: pdfium.HEAPU8[idx] ?? 0,
          g: pdfium.HEAPU8[idx + 1] ?? 0,
          r: pdfium.HEAPU8[idx + 2] ?? 0,
        };
      };
      const clippedOut = px(150, 100);
      const fgRed = px(45, 155);
      expect(clippedOut.r).toBeGreaterThan(240);
      expect(clippedOut.g).toBeGreaterThan(240);
      expect(clippedOut.b).toBeGreaterThan(240);
      expect(fgRed.r).toBeGreaterThan(200);
      expect(fgRed.b).toBeLessThan(40);

      pdfium._FPDFBitmap_Destroy(bmp);
      pdfium._free(buf);
      pdfium._FPDF_ClosePage(page);
      pdfium._FPDF_CloseDocument(doc);
      pdfium._free(ptr);
    },
  );
});
