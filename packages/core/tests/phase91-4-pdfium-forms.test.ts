import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { appendAcroFormFieldsToPdf } from "../src/form-pdf-writer.js";
import { hasPdfByteToken, parseIndirectObjects } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import {
  buildChoiceAppearanceStream,
  getChoiceDocWarnings,
  getFormDocCacheParseCount,
  MAX_CHOICE_FIELDS_PER_DOC,
  MAX_CHOICE_OPTIONS_PER_FIELD,
  parseChoiceFieldMeta,
  parseChoiceFieldOptions,
  repairChoiceAppearanceInPdf,
  resetFormDocCacheStats,
} from "../src/worker/pdfium-form-opt.js";
import {
  extractPageFormFields,
  updatePageFormFieldValue,
  updatePageFormFieldWithRepair,
} from "../src/worker/pdfium-forms.js";
import { loadPdfBytesHandle, savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const localWasmDir = path.resolve(testDir, "../assets/wasm");
const sharedWasmDir = "/Volumes/ssd/codes/dootryon/packages/core/assets/wasm";
const pdfiumWasmDir = fs.existsSync(path.join(localWasmDir, "pdfium.wasm"))
  ? localWasmDir
  : sharedWasmDir;
const hasPdfiumWasm =
  fs.existsSync(path.join(pdfiumWasmDir, "pdfium.wasm")) &&
  fs.existsSync(path.join(pdfiumWasmDir, "pdfium.js"));

let cachedPdfium: Promise<PdfiumModule> | null = null;

function loadRealPdfium(): Promise<PdfiumModule> {
  if (cachedPdfium) return cachedPdfium;
  cachedPdfium = (async () => {
    const req = createRequire(import.meta.url);
    const scriptText = fs.readFileSync(path.join(pdfiumWasmDir, "pdfium.js"), "utf8");
    const pdfiumWasm = fs.readFileSync(path.join(pdfiumWasmDir, "pdfium.wasm"));
    return new Promise<PdfiumModule>((resolve, reject) => {
      const config: Record<string, unknown> = {
        wasmBinary: pdfiumWasm,
        onRuntimeInitialized: () => {
          (config._FPDF_InitLibrary as () => void)();
          resolve(config as unknown as PdfiumModule);
        },
        onAbort: (r: unknown) => reject(new Error(`PDFium abort: ${String(r)}`)),
      };
      new Function("Module", "require", "__dirname", "__filename", scriptText)(
        config,
        req,
        pdfiumWasmDir,
        path.join(pdfiumWasmDir, "pdfium.js"),
      );
    });
  })();
  return cachedPdfium;
}

function buildPdf(objs: string[], rootNum = 1): Uint8Array {
  let out = "%PDF-1.4\n";
  const offs = [0];
  for (let i = 0; i < objs.length; i++) {
    offs.push(out.length);
    out += `${i + 1} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xrefOff = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${rootNum} 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  return encodeRawLatin1(out);
}

function encodeUtf16BeHex(text: string): string {
  let hex = "FEFF";
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

function encodeUtf16LeBytes(text: string): Uint8Array {
  const buf = new Uint8Array((text.length + 1) * 2);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    buf[i * 2] = code & 0xff;
    buf[i * 2 + 1] = (code >> 8) & 0xff;
  }
  return buf;
}

function renderAndInspectBox(
  pdfium: PdfiumModule,
  docHandle: number,
  pageWidth = 612,
  pageHeight = 792,
): { dark: number; interiorDark: number; text: string } {
  const page = pdfium._FPDF_LoadPage(docHandle, 0);
  const buf = pdfium._malloc(pageWidth * pageHeight * 4);
  pdfium.HEAPU8.fill(255, buf, buf + pageWidth * pageHeight * 4);
  const bmp = pdfium._FPDFBitmap_CreateEx(pageWidth, pageHeight, 4, buf, pageWidth * 4);
  pdfium._FPDF_RenderPageBitmap(bmp, page, 0, 0, pageWidth, pageHeight, 0, 1);
  let dark = 0;
  let interiorDark = 0;
  for (let y = 566; y <= 594; y++) {
    for (let x = 48; x <= 252; x++) {
      const i = (y * pageWidth + x) * 4;
      const lum =
        (pdfium.HEAPU8[buf + i] + pdfium.HEAPU8[buf + i + 1] + pdfium.HEAPU8[buf + i + 2]) / 3;
      if (lum < 200) {
        dark++;
        if (x >= 53 && x <= 245 && y >= 571 && y <= 589) interiorDark++;
      }
    }
  }
  const tp = pdfium._FPDFText_LoadPage(page);
  let text = "";
  for (let i = 0; i < pdfium._FPDFText_CountChars(tp); i++) {
    text += String.fromCharCode(pdfium._FPDFText_GetUnicode(tp, i));
  }
  pdfium._FPDFText_ClosePage(tp);
  pdfium._FPDFBitmap_Destroy(bmp);
  pdfium._free(buf);
  pdfium._FPDF_ClosePage(page);
  return { dark, interiorDark, text };
}

function buildChoiceManyPdf(fieldCount: number, optionsPerField: number): Uint8Array {
  const fieldRefs: string[] = [];
  const objs: string[] = ["", "", ""];
  const opts = Array.from({ length: optionsPerField }, (_, i) => `(Opt${i})`).join(" ");
  for (let i = 0; i < fieldCount; i++) {
    const objNum = objs.length + 1;
    fieldRefs.push(`${objNum} 0 R`);
    objs.push(
      `<< /Type /Annot /Subtype /Widget /FT /Ch /T (field_${i}) /Opt [${opts}] /Rect [10 10 120 30] >>`,
    );
  }
  objs[0] = `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${fieldRefs.join(" ")}] >> >>`;
  objs[1] = "<< /Type /Pages /Kids [3 0 R] /Count 1 >>";
  objs[2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [${fieldRefs.join(" ")}] >>`;
  return buildPdf(objs);
}

describe("Phase 91-4 #1349: single-parse choice field cache & limits", () => {
  it("parses document structure once regardless of choice field count and invalidates on switch", () => {
    resetFormDocCacheStats();
    const pdfA = buildChoiceManyPdf(25, 4);
    for (let i = 0; i < 25; i++) {
      expect(parseChoiceFieldOptions(pdfA, `field_${i}`).map((o) => o.label)).toEqual([
        "Opt0",
        "Opt1",
        "Opt2",
        "Opt3",
      ]);
    }
    expect(getFormDocCacheParseCount()).toBe(1);

    // Calling again on a freshly copied Uint8Array of the same document still hits cache.
    const pdfACopy = new Uint8Array(pdfA);
    expect(parseChoiceFieldOptions(pdfACopy, "field_0")).toHaveLength(4);
    expect(getFormDocCacheParseCount()).toBe(1);

    // Switching to a different document immediately invalidates cache and parses once more.
    const pdfB = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R] >>",
      "<< /Type /Annot /Subtype /Widget /FT /Ch /T (field_0) /Opt [(Paris) (London)] /Rect [10 10 120 30] >>",
    ]);
    expect(parseChoiceFieldOptions(pdfB, "field_0").map((o) => o.label)).toEqual([
      "Paris",
      "London",
    ]);
    expect(getFormDocCacheParseCount()).toBe(2);
  });

  it("enforces field count and option count limits and reports warnings", () => {
    resetFormDocCacheStats();
    const warnings: string[] = [];
    const manyFieldsPdf = buildChoiceManyPdf(MAX_CHOICE_FIELDS_PER_DOC + 5, 2);
    expect(parseChoiceFieldOptions(manyFieldsPdf, "field_0", (m) => warnings.push(m))).toHaveLength(
      2,
    );
    expect(warnings.some((w) => w.includes(`${MAX_CHOICE_FIELDS_PER_DOC}`))).toBe(true);
    expect(
      parseChoiceFieldOptions(manyFieldsPdf, `field_${MAX_CHOICE_FIELDS_PER_DOC + 1}`),
    ).toEqual([]);

    resetFormDocCacheStats();
    const optWarnings: string[] = [];
    const manyOptsPdf = buildChoiceManyPdf(1, MAX_CHOICE_OPTIONS_PER_FIELD + 25);
    const items = parseChoiceFieldOptions(manyOptsPdf, "field_0", (m) => optWarnings.push(m));
    expect(items).toHaveLength(MAX_CHOICE_OPTIONS_PER_FIELD);
    expect(optWarnings.some((w) => w.includes(`${MAX_CHOICE_OPTIONS_PER_FIELD}`))).toBe(true);
    expect(getChoiceDocWarnings(manyOptsPdf).length).toBeGreaterThan(0);
  });

  it("does not hang on cyclic /Parent references", () => {
    resetFormDocCacheStats();
    const cyclicPdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R] >>",
      "<< /Type /Annot /Subtype /Widget /FT /Ch /Parent 5 0 R /Rect [10 10 120 30] >>",
      "<< /Parent 4 0 R >>",
    ]);
    expect(parseChoiceFieldOptions(cyclicPdf, "missing")).toEqual([]);
  });
});

describe("Phase 91-4 #1430: emoji surrogate pairs & failure warning", () => {
  it("reports failure when a backend drops characters instead of returning updated: true", () => {
    const mem = new Uint8Array(65536);
    let nextPtr = 64;
    const malloc = (s: number) => {
      const p = (nextPtr + 7) & ~7;
      nextPtr = p + s;
      return p;
    };
    const write = (txt: string, ptr: number, len: number) => {
      const b = encodeUtf16LeBytes(txt);
      if (ptr && len >= b.byteLength) mem.set(b, ptr);
      return b.byteLength;
    };
    // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
    const mock = {
      HEAPU8: mem,
      HEAP32: new Int32Array(mem.buffer),
      HEAPF32: new Float32Array(mem.buffer),
      _malloc: malloc,
      _free: vi.fn(),
      _FPDF_LoadPage: () => 10,
      _FPDF_ClosePage: vi.fn(),
      _FPDFDOC_InitFormFillEnvironment: () => 99,
      _FPDFDOC_ExitFormFillEnvironment: vi.fn(),
      _FORM_OnAfterLoadPage: vi.fn(),
      _FORM_OnBeforeClosePage: vi.fn(),
      _FPDFPage_GetAnnot: () => 100,
      _FPDFPage_CloseAnnot: vi.fn(),
      _FPDFAnnot_GetSubtype: () => 20,
      _FPDFAnnot_GetFormFieldType: () => 6,
      _FPDFAnnot_GetFormFieldValue: (_f: number, _a: number, p: number, l: number) =>
        write("한글  x", p, l),
      _FPDFAnnot_SetStringValue: () => 1,
      _FPDFAnnot_SetAP: () => 1,
      _FPDFPage_GenerateContent: () => 1,
    } as unknown as PdfiumModule;
    // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols
    const warn = vi.fn();
    expect(updatePageFormFieldValue(mock, 1, 0, 0, "한글 😀 x", undefined, undefined, warn)).toBe(
      false,
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("한글 😀 x");
  });

  it.skipIf(!hasPdfiumWasm)(
    "real PDFium preserves emoji surrogate pairs (`한글 😀 x`) across set, save, and reload",
    async () => {
      const pdfium = await loadRealPdfium();
      const pdf = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /NeedAppearances true >> >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R] >>",
        "<< /Type /Annot /Subtype /Widget /FT /Tx /T (note) /V (Hello) /Rect [50 700 250 724] /DA (/Helv 12 Tf 0 g) >>",
      ]);
      const expected = "한글 😀 x";
      const h = loadPdfBytesHandle(pdfium, pdf);
      let saved: Uint8Array;
      try {
        expect(updatePageFormFieldValue(pdfium, h.docHandle, 0, 0, expected, pdf)).toBe(true);
        const fields = extractPageFormFields(pdfium, h.docHandle, 0, 612, 792, pdf);
        expect(fields[0]?.value).toBe(expected);
        saved = new Uint8Array(savePdfDocument(pdfium, h.docHandle));
      } finally {
        pdfium._FPDF_CloseDocument(h.docHandle);
        pdfium._free(h.dataPtr);
      }
      const h2 = loadPdfBytesHandle(pdfium, saved);
      try {
        const reloaded = extractPageFormFields(pdfium, h2.docHandle, 0, 612, 792, saved);
        expect(reloaded[0]?.value).toBe(expected);
      } finally {
        pdfium._FPDF_CloseDocument(h2.docHandle);
        pdfium._free(h2.dataPtr);
      }
    },
  );
});

describe("Phase 91-4 #1431: multi-select list box values", () => {
  it("parses all selected values from /V [...] including UTF-16BE and indirect arrays", () => {
    resetFormDocCacheStats();
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R] >>",
      "<< /Type /Annot /Subtype /Widget /FT /Ch /Ff 2097152 /T (items) /Opt [(One) (Two) (Three)] /V 5 0 R /Rect [50 600 200 680] >>",
      "[(One) (Three)]",
    ]);
    const meta = parseChoiceFieldMeta(pdf, "items");
    expect(meta.multiSelect).toBe(true);
    expect(meta.selectedValues).toEqual(["One", "Three"]);
  });

  it.skipIf(!hasPdfiumWasm)(
    "real PDFium returns all selected values for /Ff 2097152 and preserves them on save",
    async () => {
      resetFormDocCacheStats();
      const pdfium = await loadRealPdfium();
      const pdf = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /NeedAppearances true >> >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R] >>",
        "<< /Type /Annot /Subtype /Widget /FT /Ch /Ff 2097152 /T (multi) /Opt [(One) (Two) (Three)] /V [(One) (Three)] /Rect [50 600 200 680] >>",
      ]);
      const h = loadPdfBytesHandle(pdfium, pdf);
      let saved: Uint8Array;
      try {
        const fields = extractPageFormFields(pdfium, h.docHandle, 0, 612, 792, pdf);
        expect(fields[0]?.multiple).toBe(true);
        expect(fields[0]?.selectedValues).toEqual(["One", "Three"]);
        saved = new Uint8Array(savePdfDocument(pdfium, h.docHandle));
      } finally {
        pdfium._FPDF_CloseDocument(h.docHandle);
        pdfium._free(h.dataPtr);
      }
      resetFormDocCacheStats();
      const h2 = loadPdfBytesHandle(pdfium, saved);
      try {
        const fields2 = extractPageFormFields(pdfium, h2.docHandle, 0, 612, 792, saved);
        expect(fields2[0]?.selectedValues).toEqual(["One", "Three"]);
        let updatedBytes = saved;
        expect(
          updatePageFormFieldWithRepair(
            pdfium,
            h2.docHandle,
            0,
            0,
            "One\nThree",
            saved,
            undefined,
            true,
            (repaired) => {
              updatedBytes = repaired;
            },
          ),
        ).toBe(true);
        expect(parseChoiceFieldMeta(updatedBytes, "multi").selectedValues).toEqual([
          "One",
          "Three",
        ]);
      } finally {
        pdfium._FPDF_CloseDocument(h2.docHandle);
        pdfium._free(h2.dataPtr);
      }
    },
  );
});

describe("Phase 91-4 #1521: combobox /AP bbox, resources, and encoding", () => {
  it("emits pure-ASCII appearance streams for English, Korean, and mixed text", () => {
    const eng = buildChoiceAppearanceStream("Jeju", 200, 24);
    expect(eng).toContain("/Helv 12 Tf");
    expect(eng).toContain("(Jeju) Tj");

    const isAscii = (s: string) => {
      for (let i = 0; i < s.length; i++) {
        if (s.charCodeAt(i) > 0x7f) return false;
      }
      return true;
    };
    const ko = buildChoiceAppearanceStream("제주", 200, 24);
    expect(ko).toContain("/KFont 12 Tf");
    expect(ko).toContain("<C81CC8FC> Tj");
    expect(isAscii(ko)).toBe(true);

    const mixed = buildChoiceAppearanceStream("Seoul 서울", 200, 24);
    expect(mixed).toContain("/Helv 12 Tf");
    expect(mixed).toContain("(Seoul ) Tj");
    expect(mixed).toContain("/KFont 12 Tf");
    expect(mixed).toContain("<C11CC6B8> Tj");
    expect(isAscii(mixed)).toBe(true);
  });

  it.skipIf(!hasPdfiumWasm)(
    "real PDFium save & flatten render valid /BBox, /Resources, and encoding for Jeju and 제주",
    async () => {
      const pdfium = await loadRealPdfium();
      for (const [initial, next, isKorean] of [
        ["Seoul", "Jeju", false],
        ["서울", "제주", true],
      ] as const) {
        resetFormDocCacheStats();
        const optLit = isKorean
          ? `[${encodeUtf16BeHex(initial)} ${encodeUtf16BeHex(next)}]`
          : `[(${initial}) (${next})]`;
        const valLit = isKorean ? encodeUtf16BeHex(initial) : `(${initial})`;
        const apBody =
          "q 1 1 1 rg 0 0 200 24 re f 0 g 0 0 200 24 re S BT /Helv 12 Tf 2 7 Td (Old) Tj ET Q";
        const pdf = buildPdf([
          "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /DA (/Helv 12 Tf 0 g) /DR << /Font << /Helv 6 0 R >> >> >> >>",
          "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R] >>",
          `<< /Type /Annot /Subtype /Widget /FT /Ch /Ff 131072 /T (city) /Opt ${optLit} /V ${valLit} /Rect [50 200 250 224] /DA (/Helv 12 Tf 0 g) /AP << /N 5 0 R >> >>`,
          `<< /Type /XObject /Subtype /Form /BBox [0 0 200 24] /Resources << /Font << /Helv 6 0 R >> >> /Length ${apBody.length} >>\nstream\n${apBody}\nendstream`,
          "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        ]);

        let currentBytes = pdf;
        const h = loadPdfBytesHandle(pdfium, pdf);
        let saved: Uint8Array;
        try {
          expect(
            updatePageFormFieldWithRepair(
              pdfium,
              h.docHandle,
              0,
              0,
              next,
              currentBytes,
              undefined,
              true,
              (repaired) => {
                currentBytes = repaired;
              },
            ),
          ).toBe(true);
          saved = currentBytes;
        } finally {
          pdfium._FPDF_CloseDocument(h.docHandle);
          pdfium._free(h.dataPtr);
        }

        // Verify saved /AP /N object dictionary & stream structure.
        const objs = parseIndirectObjects(saved);
        const lastForm = [...objs]
          .reverse()
          .find((o) => decodeRawLatin1(o.bodyBytes).includes("/Subtype /Form"));
        expect(lastForm).toBeDefined();
        const formText = decodeRawLatin1(lastForm?.bodyBytes ?? new Uint8Array());
        expect(formText).toContain("/BBox [0 0 200.00 24.00]");
        expect(formText).toContain("/Resources << /Font <<");
        expect(formText).not.toContain("\xfe\xff");
        if (isKorean) {
          expect(formText).toContain("/KFont");
          expect(formText).toContain("<C81CC8FC> Tj");
          expect(hasPdfByteToken(saved, "/UniKS-UTF16-H")).toBe(true);
        } else {
          expect(formText).toContain("/Helv");
          expect(formText).toContain("(Jeju) Tj");
        }

        // Flatten via real PDFium and verify extracted text + rendered pixels.
        const hs = loadPdfBytesHandle(pdfium, saved);
        let flatBytes: Uint8Array;
        try {
          const pg = pdfium._FPDF_LoadPage(hs.docHandle, 0);
          pdfium._FPDFPage_Flatten(pg, 0);
          pdfium._FPDFPage_GenerateContent(pg);
          pdfium._FPDF_ClosePage(pg);
          flatBytes = new Uint8Array(savePdfDocument(pdfium, hs.docHandle));
        } finally {
          pdfium._FPDF_CloseDocument(hs.docHandle);
          pdfium._free(hs.dataPtr);
        }

        const hf = loadPdfBytesHandle(pdfium, flatBytes);
        try {
          const rendered = renderAndInspectBox(pdfium, hf.docHandle);
          expect(rendered.text).toContain(next);
          expect(rendered.dark).toBeGreaterThan(200);
          if (!isKorean) expect(rendered.interiorDark).toBeGreaterThan(20);
        } finally {
          pdfium._FPDF_CloseDocument(hf.docHandle);
          pdfium._free(hf.dataPtr);
        }
      }
    },
  );

  it("leaves encrypted PDFs untouched in repairChoiceAppearanceInPdf", () => {
    const enc = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
    ]);
    const fakeEnc = encodeRawLatin1(
      decodeRawLatin1(enc).replace("/Root 1 0 R", "/Root 1 0 R /Encrypt 99 0 R"),
    );
    expect(
      repairChoiceAppearanceInPdf(fakeEnc, { pageIndex: 0, annotIndex: 0, displayLabel: "Jeju" }),
    ).toBe(fakeEnc);
  });
});

describe("Phase 91-4 #1605: /Sig signature field mapping", () => {
  it.skipIf(!hasPdfiumWasm)(
    "real PDFium maps appended /Sig widget to type signature and rejects text overwrites",
    async () => {
      const pdfium = await loadRealPdfium();
      const base = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
      ]);
      const withFields = appendAcroFormFieldsToPdf(
        base,
        [
          {
            id: "s1",
            name: "select_1",
            type: "select",
            pageIndex: 0,
            rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.04 },
            options: ["A", "B"],
          },
          {
            id: "sig1",
            name: "signature_2",
            type: "signature",
            pageIndex: 0,
            rect: { left: 0.1, top: 0.2, width: 0.3, height: 0.08 },
          },
        ],
        [{ width: 612, height: 792 }],
      );
      const h = loadPdfBytesHandle(pdfium, withFields);
      try {
        const fields = extractPageFormFields(pdfium, h.docHandle, 0, 612, 792, withFields);
        const sel = fields.find((f) => f.name === "select_1");
        const sig = fields.find((f) => f.name === "signature_2");
        expect(sel?.type).toBe("select");
        expect(sig?.type).toBe("signature");
        if (sig) {
          expect(
            updatePageFormFieldValue(pdfium, h.docHandle, 0, sig.annotIndex, "overwrite"),
          ).toBe(false);
          expect(updatePageFormFieldValue(pdfium, h.docHandle, 0, sig.annotIndex, true)).toBe(
            false,
          );
        }
      } finally {
        pdfium._FPDF_CloseDocument(h.docHandle);
        pdfium._free(h.dataPtr);
      }
    },
  );
});
