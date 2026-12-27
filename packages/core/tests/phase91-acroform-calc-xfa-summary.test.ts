import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  afNumberFormat,
  afPercentFormat,
  afRangeValidate,
  afSimpleCalculate,
  evaluateFormCalculations,
  evaluateSafeArithmetic,
  executeAcroFormScript,
} from "../src/acroform-js.js";
import { concatBytes } from "../src/pdf-crypto.js";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { convertXfaToAcroFormPdf } from "../src/xfa-convert.js";
import {
  buildXfaConvertedSummary,
  countConvertedFieldsInPdf,
  inspectXfaTemplateCandidates,
} from "../src/xfa-convert-summary.js";

const Dirname = dirname(fileURLToPath(import.meta.url));
const WASM_JS_PATH = resolve(Dirname, "../assets/wasm/pdfium.js");
const WASM_BIN_PATH = resolve(Dirname, "../assets/wasm/pdfium.wasm");
const hasPdfiumWasm = existsSync(WASM_JS_PATH) && existsSync(WASM_BIN_PATH);

function buildXfaPdf(xml: string | null, includeXfaMarker = true): Uint8Array {
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0];
  let cur = 0;
  const push = (b: Uint8Array) => {
    chunks.push(b);
    cur += b.byteLength;
  };
  const addObj = (id: number, body: Uint8Array[]) => {
    offsets[id] = cur;
    push(encodeRawLatin1(`${id} 0 obj\n`));
    for (const b of body) push(b);
    push(encodeRawLatin1("\nendobj\n"));
  };
  push(encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n"));
  addObj(1, [encodeRawLatin1("<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>")]);
  addObj(2, [encodeRawLatin1("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")]);
  addObj(3, [encodeRawLatin1("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>")]);
  if (includeXfaMarker && xml !== null) {
    const streamBody = new TextEncoder().encode(xml);
    addObj(4, [encodeRawLatin1("<< /Fields [] /XFA [(xdp) 5 0 R] >>")]);
    addObj(5, [
      encodeRawLatin1(`<< /Length ${streamBody.byteLength} >>\nstream\n`),
      streamBody,
      encodeRawLatin1("\nendstream"),
    ]);
  } else if (includeXfaMarker) {
    addObj(4, [encodeRawLatin1("<< /Fields [] /XFA 99 0 R >>")]);
  } else {
    addObj(4, [encodeRawLatin1("<< /Fields [] >>")]);
  }
  const count = includeXfaMarker && xml !== null ? 6 : 5;
  const xrefOff = cur;
  let xref = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let i = 1; i < count; i++) {
    xref += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  push(
    encodeRawLatin1(
      `${xref}trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`,
    ),
  );
  return concatBytes(chunks);
}

interface PdfiumModule {
  // biome-ignore lint/style/useNamingConvention: Emscripten PDFium export name
  HEAPU8: Uint8Array;
  _malloc: (n: number) => number;
  _free: (p: number) => void;
  // biome-ignore lint/style/useNamingConvention: Emscripten PDFium export name
  _FPDF_InitLibrary: () => void;
  // biome-ignore lint/style/useNamingConvention: Emscripten PDFium export name
  _FPDF_LoadMemDocument: (ptr: number, len: number, pw: number) => number;
  // biome-ignore lint/style/useNamingConvention: Emscripten PDFium export name
  _FPDF_CloseDocument: (doc: number) => void;
  // biome-ignore lint/style/useNamingConvention: Emscripten PDFium export name
  _FPDF_GetPageCount: (doc: number) => number;
  // biome-ignore lint/style/useNamingConvention: Emscripten PDFium export name
  _FPDF_LoadPage: (doc: number, idx: number) => number;
  // biome-ignore lint/style/useNamingConvention: Emscripten PDFium export name
  _FPDF_ClosePage: (page: number) => void;
  // biome-ignore lint/style/useNamingConvention: Emscripten PDFium export name
  _FPDFPage_GetAnnotCount: (page: number) => number;
}

async function loadPdfiumModule(): Promise<PdfiumModule> {
  const script = readFileSync(WASM_JS_PATH, "utf8");
  const wasmBinary = readFileSync(WASM_BIN_PATH);
  return new Promise((resolveMod) => {
    const mod: Record<string, unknown> = {
      wasmBinary,
      onRuntimeInitialized: () => resolveMod(mod as unknown as PdfiumModule),
    };
    const runner = new Function("Module", "require", "__dirname", "__filename", script);
    runner(mod, () => ({}), dirname(WASM_JS_PATH), WASM_JS_PATH);
  });
}

describe("Phase 91-1 #1215 — Unicode/dotted AcroForm calcs, failure propagation, float cleanup", () => {
  it("evaluates Korean and dotted field names in arithmetic and AFSimple_Calculate", () => {
    const out = evaluateFormCalculations(
      [
        { name: "공급가", calculate: "단가 * 수량" },
        { name: "합계", calculate: 'AFSimple_Calculate("SUM", "공급가,세액")' },
        { name: "item.subtotal", calculate: "item.price * item.qty" },
        { name: "item.total", calculate: 'AFSimple_Calculate("SUM", "item.subtotal, item.tax")' },
      ],
      Object.fromEntries([
        ["단가", 1000],
        ["수량", 3],
        ["세액", 300],
        ["item.price", 250],
        ["item.qty", 4],
        ["item.tax", 100],
      ]),
    );
    expect(out.errors).toEqual({});
    expect(out.values.공급가).toBe(3000);
    expect(out.formatted.공급가).toBe("3000");
    expect(out.values.합계).toBe(3300);
    expect(out.formatted.합계).toBe("3300");
    expect(out.values["item.subtotal"]).toBe(1000);
    expect(out.values["item.total"]).toBe(1100);
  });

  it("propagates upstream calculation failure to dependent fields without substituting 0", () => {
    const out = evaluateFormCalculations(
      [
        { name: "공급가", calculate: "단가 / 수량" },
        { name: "합계", calculate: 'AFSimple_Calculate("SUM", "공급가,세액")' },
        { name: "총액", calculate: "합계 * 1.1" },
        { name: "독립항목", calculate: "세액 + 50" },
      ],
      Object.fromEntries([
        ["단가", 1000],
        ["수량", 0],
        ["세액", 300],
        ["공급가", 999],
        ["합계", 1299],
      ]),
    );
    expect(out.errors.공급가).toMatch(/Division by zero/);
    expect(out.values.공급가).toBeUndefined();
    expect(out.formatted.공급가).toBeUndefined();

    expect(out.errors.합계).toMatch(/공급가/);
    expect(out.values.합계).toBeUndefined();
    expect(out.formatted.합계).toBeUndefined();

    expect(out.errors.총액).toMatch(/합계/);
    expect(out.values.총액).toBeUndefined();
    expect(out.formatted.총액).toBeUndefined();

    expect(out.errors.독립항목).toBeUndefined();
    expect(out.values.독립항목).toBe(350);
  });

  it("cleans IEEE-754 float artifacts and negative zero while preserving large integers", () => {
    const calc = evaluateFormCalculations(
      [
        { name: "sum", calculate: "0.1 + 0.2" },
        { name: "simpleSum", calculate: 'AFSimple_Calculate("SUM", "a,b")' },
        { name: "cancel", calculate: "0.1 + 0.2 - 0.3" },
        { name: "negZero", calculate: "-5 * 0" },
        { name: "tinyNeg", calculate: "-0.001", format: "AFNumber_Format(2, 0, 0, 0, '', true)" },
        { name: "bigInt", calculate: "1234567890123 + 0" },
      ],
      { a: 0.1, b: 0.2 },
    );
    expect(calc.errors).toEqual({});
    expect(calc.values.sum).toBe(0.3);
    expect(calc.formatted.sum).toBe("0.3");
    expect(calc.values.simpleSum).toBe(0.3);
    expect(calc.values.cancel).toBe(0);
    expect(Object.is(calc.values.negZero, 0)).toBe(true);
    expect(calc.formatted.tinyNeg).toBe("0.00");
    expect(calc.values.bigInt).toBe(1234567890123);

    expect(afSimpleCalculate("PRD", ["a", "b"], { a: -5, b: 0 })).toBe(0);
    expect(Object.is(afSimpleCalculate("PRD", ["a", "b"], { a: -5, b: 0 }), 0)).toBe(true);
    expect(afNumberFormat(-0.001, 2, 0, 0, 0, "", true)).toBe("0.00");
    expect(afNumberFormat(-0.001, 2, 0, 2, 0, "$", true)).toBe("$0.00");
    expect(afNumberFormat(-0.005, 2, 0, 0, 0, "", true)).toBe("-0.01");
    expect(afPercentFormat(-0.00001, 2, 0)).toBe("0.00%");
    expect(evaluateSafeArithmetic("10 / 3", {})).toBeCloseTo(10 / 3, 12);
  });

  it("keeps sandbox checks intact for dotted and Unicode expressions", () => {
    expect(() => executeAcroFormScript("item.constructor", { "item.constructor": 1 })).toThrow();
    expect(() =>
      executeAcroFormScript("공급가 + eval('1')", Object.fromEntries([["공급가", 1]])),
    ).toThrow();
    expect(() => executeAcroFormScript('AFSimple_Calculate("SUM", "a.__proto__")', {})).toThrow();
    expect(evaluateSafeArithmetic("공급가eval + 1", Object.fromEntries([["공급가eval", 9]]))).toBe(
      10,
    );
  });
});

describe("Phase 91-1 #1432 — Optional blank numeric fields pass validation and stay empty", () => {
  it("passes afRangeValidate for blank values while still validating explicit zero", () => {
    expect(afRangeValidate("", true, 1, true, 10)).toEqual({ valid: true });
    expect(afRangeValidate("   ", true, 1, true, 10)).toEqual({ valid: true });
    expect(executeAcroFormScript("AFRange_Validate(true, 1, true, 10)", {}, undefined).valid).toBe(
      true,
    );
    expect(afRangeValidate(0, true, 1, true, 10).valid).toBe(false);
    expect(afRangeValidate("0", true, 1, true, 10).valid).toBe(false);
  });

  it("formats blank numeric and percent fields as empty string instead of 0.00 or -0.00", () => {
    expect(afNumberFormat("", 2, 0, 0, 0, "$", true)).toBe("");
    expect(afNumberFormat("   ", 2)).toBe("");
    expect(afPercentFormat("", 2)).toBe("");
    expect(afNumberFormat(0, 2, 0, 0, 0, "$", true)).toBe("$0.00");
    expect(afPercentFormat(0, 2)).toBe("0.00%");

    const out = evaluateFormCalculations(
      [
        {
          name: "optionalFee",
          validate: "AFRange_Validate(true, 100, true, 10000)",
          format: 'AFNumber_Format(2, 0, 0, 0, "$", true)',
        },
        {
          name: "omittedRate",
          validate: "AFRange_Validate(true, 0.1, true, 1)",
          format: "AFPercent_Format(2, 0)",
        },
      ],
      { optionalFee: "" },
    );
    expect(out.errors).toEqual({});
    expect(out.formatted.optionalFee).toBe("");
    expect(out.formatted.omittedRate).toBe("");
  });
});

describe("Phase 91-1 #1119 — Privacy-safe XFA conversion summary", () => {
  it("reports complete summary and matches reopened PDF field count", () => {
    const xml =
      '<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">' +
      '<template><subform name="f">' +
      '<field name="synthetic_name"><ui><textEdit/></ui></field>' +
      '<field name="synthetic_opt"><ui><choiceList/></ui><items><text>A</text><text>B</text></items></field>' +
      '<field name="synthetic_chk"><ui><checkButton/></ui></field>' +
      "<!-- <field><ui><textEdit/></ui></field> -->" +
      "</subform></template>" +
      "<xfa:datasets><xfa:data><synthetic_name>SYNTH_USER_VALUE</synthetic_name></xfa:data></xfa:datasets>" +
      "</xdp:xdp>";
    const res = convertXfaToAcroFormPdf(buildXfaPdf(xml));
    expect(res.convertedCount).toBe(3);
    expect(countConvertedFieldsInPdf(res.bytes)).toBe(3);
    expect(res.summary).toEqual({
      status: "complete",
      passthrough: false,
      targetCount: 3,
      convertedCount: 3,
      excludedCount: 0,
      unknownCount: 0,
      fallbackLayoutCount: 3,
      defaultedChoiceCount: 0,
      overflowPageCount: 0,
      warningCount: res.warnings.length,
    });
    const serialized = JSON.stringify(res.summary);
    expect(serialized).not.toContain("synthetic_name");
    expect(serialized).not.toContain("synthetic_opt");
    expect(serialized).not.toContain("SYNTH_USER_VALUE");
    expect(serialized).not.toContain("automatic 2-column");
  });

  it("distinguishes partial conversion and keeps privacy for defaulted choices", () => {
    const xml =
      '<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">' +
      '<template><subform name="f">' +
      '<field name="secret_choice"><ui><choiceList/></ui></field>' +
      "<field><ui><textEdit/></ui></field>" +
      '<field name="self_closed_item"/>' +
      "</subform></template>" +
      "<xfa:datasets><xfa:data><secret_choice>PRIVATE_VAL</secret_choice></xfa:data></xfa:datasets>" +
      "</xdp:xdp>";
    const res = convertXfaToAcroFormPdf(buildXfaPdf(xml));
    expect(res.convertedCount).toBe(1);
    expect(countConvertedFieldsInPdf(res.bytes)).toBe(1);
    expect(res.summary.status).toBe("partial");
    expect(res.summary.passthrough).toBe(false);
    expect(res.summary.targetCount).toBe(3);
    expect(res.summary.convertedCount).toBe(1);
    expect(res.summary.excludedCount).toBe(2);
    expect(res.summary.unknownCount).toBe(0);
    expect(res.summary.defaultedChoiceCount).toBe(1);
    expect(res.warnings.some((w) => w.includes("secret_choice"))).toBe(true);

    const serialized = JSON.stringify(res.summary);
    expect(serialized).not.toContain("secret_choice");
    expect(serialized).not.toContain("PRIVATE_VAL");
    expect(serialized).not.toContain("self_closed_item");
    expect(serialized).not.toContain("no XFA <items>");
  });

  it("distinguishes passthrough and leaves uncountable fields as null rather than 0", () => {
    // 1. Valid empty template -> known 0 counts
    const emptyXml = '<xdp:xdp><template><subform name="empty"/></template></xdp:xdp>';
    const emptyPdf = buildXfaPdf(emptyXml);
    const emptyRes = convertXfaToAcroFormPdf(emptyPdf);
    expect(emptyRes.bytes).toBe(emptyPdf);
    expect(emptyRes.summary).toMatchObject({
      status: "passthrough",
      passthrough: true,
      targetCount: 0,
      convertedCount: 0,
      excludedCount: 0,
      unknownCount: 0,
    });

    // 2. Unnamed-only template -> passthrough with excluded count = 2
    const unnamedXml =
      "<xdp:xdp><template><field><ui><textEdit/></ui></field><field/></template></xdp:xdp>";
    const unnamedRes = convertXfaToAcroFormPdf(buildXfaPdf(unnamedXml));
    expect(unnamedRes.summary).toMatchObject({
      status: "passthrough",
      passthrough: true,
      targetCount: 2,
      convertedCount: 0,
      excludedCount: 2,
      unknownCount: 0,
    });

    // 3. Declared /XFA with missing stream -> null counts (NOT 0!)
    const missingStreamRes = convertXfaToAcroFormPdf(buildXfaPdf(null, true));
    expect(missingStreamRes.summary).toMatchObject({
      status: "passthrough",
      passthrough: true,
      targetCount: null,
      convertedCount: 0,
      excludedCount: null,
      unknownCount: null,
      fallbackLayoutCount: null,
      defaultedChoiceCount: null,
    });

    // 4. Malformed unclosed template -> unknown summary when rewritten counts cannot be trusted
    const malformedXml = '<template><field name="a"><ui><textEdit/></ui></field>';
    expect(inspectXfaTemplateCandidates(malformedXml).known).toBe(false);
    const malformedSummary = buildXfaConvertedSummary({
      xml: malformedXml,
      parsedFieldCount: 1,
      verifiedFieldCount: 1,
      fallbackLayoutCount: 1,
      defaultedChoiceCount: 0,
      overflowPageCount: 0,
      warningCount: 1,
    });
    expect(malformedSummary.status).toBe("unknown");
    expect(malformedSummary.targetCount).toBeNull();
    expect(malformedSummary.unknownCount).toBeNull();
  });

  it.skipIf(!hasPdfiumWasm)(
    "reopens converted multi-page PDF in PDFium WASM and matches summary.convertedCount",
    async () => {
      const fieldsXml = Array.from(
        { length: 22 },
        (_, i) => `<field name="f_${i + 1}"><ui><textEdit/></ui></field>`,
      ).join("");
      const xml =
        `<xdp:xdp><template><subform name="form">${fieldsXml}` +
        "<field><ui><textEdit/></ui></field></subform></template></xdp:xdp>";
      const res = convertXfaToAcroFormPdf(buildXfaPdf(xml));
      expect(res.summary.status).toBe("partial");
      expect(res.summary.targetCount).toBe(23);
      expect(res.summary.convertedCount).toBe(22);
      expect(res.summary.excludedCount).toBe(1);
      expect(res.summary.overflowPageCount).toBe(1);

      const pdfium = await loadPdfiumModule();
      pdfium._FPDF_InitLibrary();
      const ptr = pdfium._malloc(res.bytes.byteLength);
      pdfium.HEAPU8.set(res.bytes, ptr);
      const doc = pdfium._FPDF_LoadMemDocument(ptr, res.bytes.byteLength, 0);
      expect(doc).toBeGreaterThan(0);
      const pageCount = pdfium._FPDF_GetPageCount(doc);
      let widgetTotal = 0;
      for (let i = 0; i < pageCount; i++) {
        const page = pdfium._FPDF_LoadPage(doc, i);
        widgetTotal += pdfium._FPDFPage_GetAnnotCount(page);
        pdfium._FPDF_ClosePage(page);
      }
      pdfium._FPDF_CloseDocument(doc);
      pdfium._free(ptr);
      expect(widgetTotal).toBe(res.summary.convertedCount);
    },
  );
});
