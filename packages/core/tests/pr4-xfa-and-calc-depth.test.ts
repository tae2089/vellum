import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { evaluateFormCalculations, evaluateSafeArithmetic } from "../src/acroform-js.js";
import { concatBytes } from "../src/pdf-crypto.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { convertXfaToAcroFormPdf, evaluateXfaRules } from "../src/xfa-dynamic.js";
import { detectXfaInPdf, parseXfaXml } from "../src/xfa-parser.js";
import {
  assertWellFormedXml,
  extractAllXfaXmlFromPdf,
  extractXfaXmlFromPdf,
  saveXfaValuesToPdf,
  updateXfaDatasetsXml,
} from "../src/xfa-writer.js";

const Dirname = dirname(fileURLToPath(import.meta.url));
const WASM_JS_PATH = resolve(Dirname, "../assets/wasm/pdfium.js");
const WASM_BIN_PATH = resolve(Dirname, "../assets/wasm/pdfium.wasm");
const hasPdfiumWasm = existsSync(WASM_JS_PATH) && existsSync(WASM_BIN_PATH);

function buildXfaPdf(
  streamBody: Uint8Array,
  streamFilter?: string,
  extraStreams?: Array<{ name: string; bytes: Uint8Array; filter?: string }>,
): Uint8Array {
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
  const xfaEntries = extraStreams
    ? [...extraStreams.map((s, idx) => `(${s.name}) ${6 + idx} 0 R`), "(datasets) 5 0 R"].join(" ")
    : "(datasets) 5 0 R";
  addObj(1, [encodeRawLatin1("<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>")]);
  addObj(2, [encodeRawLatin1("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")]);
  addObj(3, [encodeRawLatin1("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>")]);
  addObj(4, [encodeRawLatin1(`<< /Fields [] /XFA [${xfaEntries}] >>`)]);
  const filterEntry = streamFilter ? ` /Filter /${streamFilter}` : "";
  addObj(5, [
    encodeRawLatin1(`<< /Length ${streamBody.byteLength}${filterEntry} >>\nstream\n`),
    streamBody,
    encodeRawLatin1("\nendstream"),
  ]);
  extraStreams?.forEach((s, idx) => {
    const f = s.filter ? ` /Filter /${s.filter}` : "";
    addObj(6 + idx, [
      encodeRawLatin1(`<< /Length ${s.bytes.byteLength}${f} >>\nstream\n`),
      s.bytes,
      encodeRawLatin1("\nendstream"),
    ]);
  });
  const count = 6 + (extraStreams?.length ?? 0);
  const xrefOff = cur;
  let xref = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let i = 1; i < count; i++) xref += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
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
  // biome-ignore lint/style/useNamingConvention: Emscripten PDFium export name
  _FPDFPage_GetAnnot: (page: number, idx: number) => number;
  // biome-ignore lint/style/useNamingConvention: Emscripten PDFium export name
  _FPDFPage_CloseAnnot: (annot: number) => void;
  // biome-ignore lint/style/useNamingConvention: Emscripten PDFium export name
  _FPDFAnnot_GetOptionCount: (form: number, annot: number) => number;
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

describe("PR 4 — XFA writer/parser/dynamic runtime & calc depth limits", () => {
  it("#800 preserves literal $100 / $& / $' values and decodes FlateDecode XFA streams", () => {
    const xml =
      '<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">' +
      '<template><subform name="f"><field name="amount"><ui><textEdit/></ui></field></subform></template>' +
      '<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><amount>0</amount></xfa:data></xfa:datasets>' +
      "</xdp:xdp>";
    const plain = buildXfaPdf(new TextEncoder().encode(xml));
    const savedPlain = saveXfaValuesToPdf(plain, { amount: "$100 $& $'" });
    expect(extractXfaXmlFromPdf(savedPlain.bytes)).toContain(
      "<amount>$100 $&amp; $&apos;</amount>",
    );
    expect(() => assertWellFormedXml(savedPlain.updatedXml)).not.toThrow();

    const compressed = deflateSync(Buffer.from(xml, "utf8"));
    const flatePdf = buildXfaPdf(new Uint8Array(compressed), "FlateDecode");
    const savedFlate = saveXfaValuesToPdf(flatePdf, { amount: "$100" });
    const reloaded = extractXfaXmlFromPdf(savedFlate.bytes);
    expect(reloaded).toContain("<amount>$100</amount>");
    expect(reloaded).toContain("<template>");

    const conv = convertXfaToAcroFormPdf(flatePdf);
    expect(conv.convertedCount).toBe(1);
    expect(decodeRawLatin1(conv.bytes)).not.toContain("/XFA");

    // Unsupported filter throws instead of corrupting
    const badFilter = buildXfaPdf(new Uint8Array([1, 2, 3]), "ASCII85Decode");
    expect(() => saveXfaValuesToPdf(badFilter, { amount: "1" })).toThrow(
      /Unsupported \/XFA stream filter/,
    );

    // Empty XFA fields preserve original /XFA
    const emptyXml =
      '<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data/></xfa:datasets></xdp:xdp>';
    const emptyPdf = buildXfaPdf(new TextEncoder().encode(emptyXml));
    const emptyConv = convertXfaToAcroFormPdf(emptyPdf);
    expect(emptyConv.convertedCount).toBe(0);
    expect(detectXfaInPdf(emptyConv.bytes)).toBe(true);
    expect(emptyConv.warnings.length).toBeGreaterThan(0);
  });

  it("#822 preserves Unicode (Hangul) field names in XML writer, parser, and rule evaluation", () => {
    const xml =
      '<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">' +
      "<xfa:data><성명>홍길동</성명><주소>서울</주소></xfa:data></xfa:datasets>";
    const updated = updateXfaDatasetsXml(
      xml,
      Object.fromEntries([
        ["성명", "김철수"],
        ["주소", "부산"],
      ]),
    );
    expect(updated).toContain("<성명>김철수</성명>");
    expect(updated).toContain("<주소>부산</주소>");
    expect(updated).not.toContain("<field>");

    const parsed = parseXfaXml(
      `<template/><xfa:datasets><xfa:data><성명>김철수</성명></xfa:data></xfa:datasets>`,
    );
    expect(parsed.fields.find((f) => f.name === "성명")?.value).toBe("김철수");

    const evalRes = evaluateXfaRules(
      {
        values: Object.fromEntries([
          ["수량", 3],
          ["단가", 100],
        ]),
      },
      [
        { kind: "calculate", targetField: "합계", expression: "수량 * 단가" },
        { kind: "calculate", targetField: "오류", expression: "없는필드 + 1" },
      ],
    );
    expect(evalRes.values.합계).toBe(300);
    expect(evalRes.values.오류).toBeUndefined();
    expect(evalRes.errors.오류).toMatch(/Unknown XFA field/);
  });

  it("#838 updates exact tag name only without touching <amount-net> or sibling fields", () => {
    const xmlBefore =
      '<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">' +
      "<xfa:data><amount-net>80</amount-net><note>ok</note><amount>1</amount></xfa:data></xfa:datasets>";
    const out1 = updateXfaDatasetsXml(xmlBefore, { amount: "90" });
    expect(out1).toBe(
      '<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">' +
        "<xfa:data><amount-net>80</amount-net><note>ok</note><amount>90</amount></xfa:data></xfa:datasets>",
    );
    expect(() => assertWellFormedXml(out1)).not.toThrow();

    const xmlAfter =
      '<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">' +
      "<xfa:data><amount>1</amount><amount-net>80</amount-net><note>ok</note></xfa:data></xfa:datasets>";
    const out2 = updateXfaDatasetsXml(xmlAfter, { amount: "90" });
    expect(out2).toContain("<amount>90</amount><amount-net>80</amount-net><note>ok</note>");
    expect(() => assertWellFormedXml(out2)).not.toThrow();
  });

  it("#839 rejects ambiguous duplicate tags identically for <amount/> and <amount></amount>", () => {
    const selfXml =
      '<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">' +
      "<xfa:data><row><amount/></row><row><amount>2</amount></row></xfa:data></xfa:datasets>";
    const pairXml =
      '<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">' +
      "<xfa:data><row><amount></amount></row><row><amount>2</amount></row></xfa:data></xfa:datasets>";
    expect(() => updateXfaDatasetsXml(selfXml, { amount: "90" })).toThrow(/Ambiguous XFA field/);
    expect(() => updateXfaDatasetsXml(pairXml, { amount: "90" })).toThrow(/Ambiguous XFA field/);
  });

  it("#840 fills self-closing <xfa:data/> in-place with a single datasets root", () => {
    const selfXml =
      '<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data/></xfa:datasets>';
    const pairXml =
      '<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data></xfa:data></xfa:datasets>';
    const resSelf = updateXfaDatasetsXml(selfXml, { amount: "90" });
    const resPair = updateXfaDatasetsXml(pairXml, { amount: "90" });
    expect(resSelf).toBe(resPair);
    expect((resSelf.match(/<xfa:datasets\b/g) ?? []).length).toBe(1);
    expect((resSelf.match(/<xfa:data\b/g) ?? []).length).toBe(1);
    expect(() => assertWellFormedXml(resSelf)).not.toThrow();
  });

  it("#841 and #842 report errors for incomplete expressions, trailing tokens, and missing columns", () => {
    const r = evaluateXfaRules(
      {
        values: { x: 77, y: 77, z: 77 },
        tables: {
          items: { name: "items", columns: ["price"], rows: [{ price: 3 }, { price: 6 }] },
        },
      },
      [
        { kind: "calculate", targetField: "x", expression: "12 +" },
        { kind: "calculate", targetField: "y", expression: "(12 + 3" },
        { kind: "calculate", targetField: "z", expression: "12 + 3 99" },
        { kind: "calculate", targetField: "ok", expression: "12 + 3" },
        { kind: "calculate", targetField: "badCol", expression: "Count(items.missing)" },
        { kind: "calculate", targetField: "badBare", expression: "Count(missing)" },
        { kind: "calculate", targetField: "sumOk", expression: "Sum(items.price)" },
      ],
    );
    expect(r.values.x).toBe(77);
    expect(r.values.y).toBe(77);
    expect(r.values.z).toBe(77);
    expect(r.errors.x).toBeTruthy();
    expect(r.errors.y).toBeTruthy();
    expect(r.errors.z).toBeTruthy();
    expect(r.values.ok).toBe(15);
    expect(r.errors.badCol).toMatch(/Unknown XFA table column/);
    expect(r.errors.badBare).toMatch(/Unknown XFA field reference/);
    expect(r.values.sumOk).toBe(9);
  });

  it("#904 enforces nesting depth and length caps on XFA and AcroForm expressions without halting siblings", () => {
    const deep = `${"(".repeat(200)}1${")".repeat(200)}`;
    const xfaRes = evaluateXfaRules({ values: { a: 4 } }, [
      { kind: "calculate", targetField: "deepField", expression: deep },
      { kind: "calculate", targetField: "sibling", expression: "a * 5" },
    ]);
    expect(xfaRes.errors.deepField).toMatch(/max nesting depth/);
    expect(xfaRes.values.sibling).toBe(20);

    expect(() => evaluateSafeArithmetic(deep, {})).toThrow(/max nesting depth/);
    const formRes = evaluateFormCalculations(
      [
        { name: "deep", calculate: deep },
        { name: "ok", calculate: "base + 10" },
      ],
      { base: 5 },
    );
    expect(formRes.errors.deep).toMatch(/max nesting depth/);
    expect(formRes.values.ok).toBe(15);
  });

  it("#823 paginates 31 converted XFA fields across 2 pages and preserves all choice options", () => {
    const textFields = Array.from(
      { length: 30 },
      (_, i) =>
        `<field name="field_${i + 1}"><caption>Field ${i + 1}</caption><ui><textEdit/></ui></field>`,
    ).join("");
    const choiceField =
      '<field name="city"><caption>City</caption><ui><choiceList/></ui>' +
      "<items><text>서울</text><text>부산</text><text>대구</text></items></field>";
    const templateXml = `<template><subform name="form1">${textFields}${choiceField}</subform></template>`;
    const dataXml =
      '<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><city>서울</city></xfa:data></xfa:datasets>';
    const pdf = buildXfaPdf(
      new Uint8Array(deflateSync(Buffer.from(dataXml, "utf8"))),
      "FlateDecode",
      [
        {
          name: "template",
          bytes: new Uint8Array(deflateSync(Buffer.from(templateXml, "utf8"))),
          filter: "FlateDecode",
        },
      ],
    );

    const allXml = extractAllXfaXmlFromPdf(pdf);
    expect(allXml).toContain("field_30");
    const conv = convertXfaToAcroFormPdf(pdf);
    expect(conv.convertedCount).toBe(31);
    expect(conv.warnings.some((w) => w.includes("overflow page"))).toBe(true);
    const raw = decodeRawLatin1(conv.bytes);
    expect(raw).not.toContain("/XFA");
    expect(raw).toContain("/Count 2");
    expect(raw).toContain("/Opt [");
    // All 3 choice options encoded as UTF-16BE hex strings in /Opt
    const optMatch = /\/Opt \[([^\]]+)\]/.exec(raw);
    expect((optMatch?.[1]?.match(/<[0-9A-F]+>/gi) ?? []).length).toBe(3);
  });

  it.skipIf(!hasPdfiumWasm)(
    "#823 real PDFium WASM loads 2-page converted AcroForm PDF with 31 non-overlapping widgets",
    async () => {
      const textFields = Array.from(
        { length: 30 },
        (_, i) => `<field name="field_${i + 1}"><ui><textEdit/></ui></field>`,
      ).join("");
      const choiceField =
        '<field name="city"><ui><choiceList/></ui><items><text>서울</text><text>부산</text></items></field>';
      const xml = `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template><subform name="f">${textFields}${choiceField}</subform></template><xfa:datasets><xfa:data><city>서울</city></xfa:data></xfa:datasets></xdp:xdp>`;
      const conv = convertXfaToAcroFormPdf(buildXfaPdf(new TextEncoder().encode(xml)));
      expect(conv.convertedCount).toBe(31);

      const pdfium = await loadPdfiumModule();
      pdfium._FPDF_InitLibrary();
      const ptr = pdfium._malloc(conv.bytes.byteLength);
      pdfium.HEAPU8.set(conv.bytes, ptr);
      const doc = pdfium._FPDF_LoadMemDocument(ptr, conv.bytes.byteLength, 0);
      expect(doc).toBeGreaterThan(0);
      expect(pdfium._FPDF_GetPageCount(doc)).toBe(2);
      const p0 = pdfium._FPDF_LoadPage(doc, 0);
      const p1 = pdfium._FPDF_LoadPage(doc, 1);
      expect(pdfium._FPDFPage_GetAnnotCount(p0)).toBe(20);
      expect(pdfium._FPDFPage_GetAnnotCount(p1)).toBe(11);
      pdfium._FPDF_ClosePage(p0);
      pdfium._FPDF_ClosePage(p1);
      pdfium._FPDF_CloseDocument(doc);
      pdfium._free(ptr);
    },
  );
});
