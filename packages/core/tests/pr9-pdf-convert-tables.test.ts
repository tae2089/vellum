import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildKoreanTestFont } from "../../../tests/e2e/korean-font-fixture.js";
import {
  createPdfFromCsv,
  createPdfFromHtml,
  createPdfFromMarkdown,
} from "../src/pdf-convert-extract.js";
import { parseCsvRows, stripInlineMarkdown } from "../src/pdf-convert-text.js";
import { extractStructuredData } from "../src/pdf-data-extract.js";
import { decodeRawLatin1 } from "../src/pdf-raw-latin1.js";

const Dirname = dirname(fileURLToPath(import.meta.url));
const WASM_JS = resolve(Dirname, "../assets/wasm/pdfium.js");
const WASM_BIN = resolve(Dirname, "../assets/wasm/pdfium.wasm");
const hasPdfiumWasm = existsSync(WASM_JS) && existsSync(WASM_BIN);

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
interface PdfiumMod {
  HEAPU8: Uint8Array;
  HEAPU16: Uint16Array;
  HEAPF64: Float64Array;
  _malloc: (n: number) => number;
  _free: (p: number) => void;
  _FPDF_InitLibrary: () => void;
  _FPDF_LoadMemDocument: (p: number, len: number, pw: number) => number;
  _FPDF_CloseDocument: (d: number) => void;
  _FPDF_GetPageCount: (d: number) => number;
  _FPDF_LoadPage: (d: number, i: number) => number;
  _FPDF_ClosePage: (p: number) => void;
  _FPDFText_LoadPage: (p: number) => number;
  _FPDFText_ClosePage: (tp: number) => void;
  _FPDFText_CountChars: (tp: number) => number;
  _FPDFText_GetUnicode: (tp: number, i: number) => number;
  _FPDFText_GetCharOrigin: (tp: number, i: number, x: number, y: number) => number;
  _FPDFText_GetCharBox: (
    tp: number,
    i: number,
    l: number,
    r: number,
    b: number,
    t: number,
  ) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

async function loadPdfium(): Promise<PdfiumMod> {
  const script = readFileSync(WASM_JS, "utf8");
  const wasmBinary = readFileSync(WASM_BIN);
  return new Promise((res) => {
    const mod: Record<string, unknown> = {
      wasmBinary,
      onRuntimeInitialized: () => res(mod as unknown as PdfiumMod),
    };
    new Function("Module", "require", "__dirname", "__filename", script)(
      mod,
      () => ({}),
      dirname(WASM_JS),
      WASM_JS,
    );
  });
}

function readPdfTextAndMaxRight(
  pdfium: PdfiumMod,
  bytes: Uint8Array,
): {
  pageCount: number;
  text: string;
  maxRightPt: number;
  origins: { char: string; x: number; y: number }[];
} {
  const ptr = pdfium._malloc(bytes.byteLength);
  pdfium.HEAPU8.set(bytes, ptr);
  const doc = pdfium._FPDF_LoadMemDocument(ptr, bytes.byteLength, 0);
  const pageCount = pdfium._FPDF_GetPageCount(doc);
  const page = pdfium._FPDF_LoadPage(doc, 0);
  const tp = pdfium._FPDFText_LoadPage(page);
  const count = pdfium._FPDFText_CountChars(tp);
  const boxPtr = pdfium._malloc(32);
  let text = "";
  let maxRightPt = 0;
  const origins: { char: string; x: number; y: number }[] = [];
  for (let i = 0; i < count; i++) {
    const ch = pdfium._FPDFText_GetUnicode(tp, i);
    if (ch > 0) text += String.fromCharCode(ch);
    if (ch > 32 && pdfium._FPDFText_GetCharOrigin(tp, i, boxPtr, boxPtr + 8)) {
      origins.push({
        char: String.fromCharCode(ch),
        x: pdfium.HEAPF64[boxPtr >> 3],
        y: pdfium.HEAPF64[(boxPtr + 8) >> 3],
      });
    }
    if (
      ch > 32 &&
      pdfium._FPDFText_GetCharBox(tp, i, boxPtr, boxPtr + 8, boxPtr + 16, boxPtr + 24)
    ) {
      const right = pdfium.HEAPF64[(boxPtr + 8) >> 3] ?? 0;
      if (right > maxRightPt) maxRightPt = right;
    }
  }
  pdfium._free(boxPtr);
  pdfium._FPDFText_ClosePage(tp);
  pdfium._FPDF_ClosePage(page);
  pdfium._FPDF_CloseDocument(doc);
  pdfium._free(ptr);
  return { pageCount, text, maxRightPt, origins };
}

describe("PR 9 — PDF Markdown/HTML/CSV conversion & structured table extraction", () => {
  it("#980 separates adjacent HTML table cells so 10 and 20 never merge into 1020", () => {
    const tbl = decodeRawLatin1(
      createPdfFromHtml("<table><tr><td>10</td><td>20</td></tr></table>"),
    );
    const single = decodeRawLatin1(createPdfFromHtml("<p>1020</p>"));
    expect(tbl).not.toBe(single);
    expect(tbl).toContain("(10 | 20)");
  });

  it("#981 preserves comparison operators and skips > inside quoted HTML attributes", () => {
    const cmp = decodeRawLatin1(createPdfFromHtml("<p>1 < 2 and 5 > 4</p>"));
    expect(cmp).toContain("1 < 2 and 5 > 4");
    const attr = decodeRawLatin1(createPdfFromHtml('<p title="5 > 4">PRICE</p>'));
    expect(attr).toContain("(PRICE)");
    expect(attr).not.toContain('4">');
  });

  it("#982 keeps leading # in plain HTML paragraphs without promoting to headings", () => {
    const raw = decodeRawLatin1(createPdfFromHtml("<p># 123</p>"));
    expect(raw).toContain("(# 123)");
    expect(raw).toContain("/F1 11 Tf");
    expect(raw).not.toContain("/F2 20 Tf");
  });

  it("#984 avoids extra trailing blank page caused by final </p>", () => {
    const html = Array.from({ length: 39 }, (_, i) => `<p>LINE${i}</p>`).join("");
    const withClose = decodeRawLatin1(createPdfFromHtml(html, { fontSize: 12 }));
    const withoutClose = decodeRawLatin1(createPdfFromHtml(html.slice(0, -4), { fontSize: 12 }));
    const countPages = (s: string) => (s.match(/\/Type \/Page\b/g) ?? []).length;
    expect(countPages(withClose)).toBe(countPages(withoutClose));
    expect(countPages(withClose)).toBe(1);
  });

  it("#985 keeps /Page /Parent and /Pages /Kids bidirectional references consistent", () => {
    const raw = decodeRawLatin1(createPdfFromMarkdown("TEST"));
    const pagesMatch = /\/Catalog \/Pages (\d+) 0 R/.exec(raw);
    const realPagesId = pagesMatch?.[1];
    expect(realPagesId).toBeTruthy();
    const pageParents = [...raw.matchAll(/\/Type \/Page \/Parent (\d+) 0 R/g)].map((m) => m[1]);
    expect(pageParents.length).toBeGreaterThanOrEqual(1);
    for (const parent of pageParents) {
      expect(parent).toBe(realPagesId);
    }
  });

  it("#994 preserves multiplication * and operators inside inline code spans", () => {
    expect(stripInlineMarkdown("Product: 2 * 3 * 4").text).toBe("Product: 2 * 3 * 4");
    expect(stripInlineMarkdown("Code: `a*b*c`").text).toBe("Code: a*b*c");
    const raw1 = decodeRawLatin1(createPdfFromMarkdown("Product: 2 * 3 * 4"));
    const raw2 = decodeRawLatin1(createPdfFromMarkdown("Code: `a*b*c`"));
    expect(raw1).toContain("(Product: 2 * 3 * 4)");
    expect(raw2).toContain("(Code: a*b*c)");
  });

  it("#996 keeps <br> line break before <b> or <strong> and bolds only the marked word", () => {
    const bPdf = decodeRawLatin1(createPdfFromHtml("<p>A<br>B <b>C</b></p>"));
    const strongPdf = decodeRawLatin1(createPdfFromHtml("<p>A<br>B <strong>C</strong></p>"));
    expect(bPdf).toContain("(A)");
    expect(bPdf).toContain("/F1 11 Tf");
    expect(bPdf).toContain("/F2 11 Tf");
    expect(bPdf).toContain("(C)");
    expect(strongPdf).toContain("(A)");
    expect(strongPdf).toContain("(C)");
  });

  it("#997 preserves explicit blank delimiter rows and quoted whitespace in CSV", () => {
    expect(parseCsvRows("A,B\n,\n1,2")).toEqual([
      ["A", "B"],
      ["", ""],
      ["1", "2"],
    ]);
    expect(parseCsvRows('A,B\n"  10  ",2')).toEqual([
      ["A", "B"],
      ["  10  ", "2"],
    ]);
    // Trailing newline alone must not add a phantom row.
    expect(parseCsvRows("A,B\n1,2\n")).toEqual([
      ["A", "B"],
      ["1", "2"],
    ]);
    expect(decodeRawLatin1(createPdfFromCsv('A,B\n"  10  ",2'))).toContain("  10  ");
  });

  it.each([
    ["quoted", '"ID","City"'],
    ["unquoted", "ID,City"],
    ["quoted with BOM", '\uFEFF"ID","City"'],
    ["unquoted with BOM", "\uFEFFID,City"],
  ])("#4160 exports a %s CSV header with the default font", (_, csv) => {
    const pdf = decodeRawLatin1(createPdfFromCsv(csv));
    expect(pdf).toContain("(ID  |  City)");
    expect(pdf).toContain("/BaseFont /Helvetica");
    expect(parseCsvRows(csv)).toEqual([["ID", "City"]]);
  });

  it("#4160 preserves literal U+FEFF inside quoted CSV fields", () => {
    expect(parseCsvRows('"\uFEFFID","Ci\uFEFFty"')).toEqual([["\uFEFFID", "Ci\uFEFFty"]]);
    expect(parseCsvRows('\uFEFF"\uFEFFID","City"\r\n"\uFEFF1",Seoul')).toEqual([
      ["\uFEFFID", "City"],
      ["\uFEFF1", "Seoul"],
    ]);
  });

  it("#1000 applies /F2 bold font only to inline **bold** runs, not the entire line", () => {
    const partial = decodeRawLatin1(createPdfFromMarkdown("plain **bold** plain"));
    const full = decodeRawLatin1(createPdfFromMarkdown("**plain bold plain**"));
    expect(partial).not.toBe(full);
    expect(partial).toMatch(/\/F1 11 Tf[^\n]+\(plain \)/);
    expect(partial).toMatch(/\/F2 11 Tf[^\n]+\(bold\)/);
    expect(partial).toMatch(/\/F1 11 Tf[^\n]+\( plain\)/);
  });

  it("#998 & #1031 handles uniformly shifted columns and right-aligned numbers of varying widths", () => {
    const row = (y: number, x: number, items: string[]) =>
      items.map((text, i) => ({ pageIndex: 0, x: x + 30 * i, y, text, width: 5, height: 10 }));
    for (const shift of [0, 14, 16]) {
      const res = extractStructuredData([...row(0, 0, ["H", "J"]), ...row(20, shift, ["A", "B"])]);
      expect(res.tables).toHaveLength(1);
      expect(res.tables[0]?.rows).toEqual([["A", "B"]]);
    }

    // #1031: right-aligned quantity & amount columns (right edge aligned at x=220 and x=360)
    const rightSpan = (pageIndex: number, y: number, rightX: number, text: string) => {
      const width = text.length * 7;
      return { pageIndex, y, x: rightX - width, width, height: 10, text };
    };
    const spans = [
      { pageIndex: 0, y: 0, x: 40, width: 28, height: 10, text: "품목" },
      rightSpan(0, 0, 220, "수량"),
      rightSpan(0, 0, 360, "금액"),
      { pageIndex: 0, y: 20, x: 40, width: 28, height: 10, text: "사과" },
      rightSpan(0, 20, 220, "2"),
      rightSpan(0, 20, 360, "1,200"),
      { pageIndex: 0, y: 40, x: 40, width: 42, height: 10, text: "노트북" },
      rightSpan(0, 40, 220, "1,500"),
      rightSpan(0, 40, 360, "1,234,567,000"),
      { pageIndex: 0, y: 60, x: 40, width: 14, height: 10, text: "귤" },
      rightSpan(0, 60, 220, "3"),
      rightSpan(0, 60, 360, "900"),
    ];
    const tableRes = extractStructuredData(spans);
    expect(tableRes.tables).toHaveLength(1);
    expect(tableRes.tables[0]?.rows).toHaveLength(3);
    expect(tableRes.tables[0]?.rows[1]).toEqual(["노트북", "1,500", "1,234,567,000"]);
  });

  it.skipIf(!hasPdfiumWasm).each([
    { source: "@@@@@@@@@@**B**", following: "B", expectedX: 155.5 },
    { source: "iiiiiiiiii**B**", following: "B", expectedX: 76.2 },
    { source: "**iiiiiiiiii**A", following: "A", expectedX: 81.8 },
  ])(
    "#4143 PDFium reads $following at the selected font's advance in $source",
    async ({ source, following, expectedX }) => {
      const pdfium = await loadPdfium();
      pdfium._FPDF_InitLibrary();
      const pdf = createPdfFromMarkdown(source, { fontSize: 10 });
      const { origins } = readPdfTextAndMaxRight(pdfium, pdf);
      expect(origins.find(({ char }) => char === following)?.x).toBeCloseTo(expectedX, 2);
      expect(decodeRawLatin1(pdf).match(/ 1 0 0 1 [^\n]+ Tm /g)).toHaveLength(1);
    },
  );

  it.skipIf(!hasPdfiumWasm)(
    "#4143 wraps mixed runs using the same advances it renders",
    async () => {
      const pdfium = await loadPdfium();
      pdfium._FPDF_InitLibrary();
      const pdf = createPdfFromHtml("<p>@@@@@@@@<b>iiiiiiii</b>B</p>", {
        fontSize: 10,
        marginPt: 260,
      });
      const { origins } = readPdfTextAndMaxRight(pdfium, pdf);
      const firstBaseline = origins[0]?.y;
      expect(
        origins
          .filter(({ y }) => y === firstBaseline)
          .map(({ char }) => char)
          .join(""),
      ).toBe("@@@@@@@@iii");
      expect(
        origins
          .filter(({ y }) => y !== firstBaseline)
          .map(({ char }) => char)
          .join(""),
      ).toBe("iiiiiB");
      expect(decodeRawLatin1(pdf)).toContain("(iii) Tj");
      expect(decodeRawLatin1(pdf)).toContain("(iiiii) Tj");
    },
  );

  it.skipIf(!hasPdfiumWasm)(
    "#4143 positions an embedded-font run using its declared CID widths",
    async () => {
      const pdfium = await loadPdfium();
      pdfium._FPDF_InitLibrary();
      const options = { fontSize: 10, ttfFontBytes: buildKoreanTestFont() };
      const pdf = createPdfFromMarkdown("AAAAAAAA**b**한", options);
      const { text, origins } = readPdfTextAndMaxRight(pdfium, pdf);
      expect(origins.find(({ char }) => char === "b")?.x).toBeCloseTo(102, 2);
      expect(origins.find(({ char }) => char === "한")?.x).toBeCloseTo(108, 2);
      expect(text).toContain("AAAAAAAAb한");
      expect(decodeRawLatin1(pdf)).toContain("/W [");

      // The missing-glyph policy (#4142) requires explicit opt-in to test the default CID width.
      const fallbackOptions = { ...options, allowMissingGlyphFallback: true };
      const fallback = createPdfFromMarkdown("i**A**", fallbackOptions);
      expect(decodeRawLatin1(fallback)).toContain("<0000> Tj");
      const renderedFallback = readPdfTextAndMaxRight(pdfium, fallback);
      expect(renderedFallback.origins.find(({ char }) => char === "A")?.x).toBeCloseTo(64, 2);
    },
  );

  it.skipIf(!hasPdfiumWasm)(
    "#999 wraps long uppercase ASCII lines (A, X, W) cleanly inside 612pt page bounds (real PDFium WASM)",
    async () => {
      const pdfium = await loadPdfium();
      pdfium._FPDF_InitLibrary();
      for (const ch of ["A", "X", "W", "n"]) {
        const bytes = createPdfFromMarkdown(ch.repeat(120));
        const info = readPdfTextAndMaxRight(pdfium, bytes);
        expect(info.pageCount).toBe(1);
        expect(info.maxRightPt).toBeLessThanOrEqual(565);
      }
    },
  );
});
