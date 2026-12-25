import { describe, expect, it } from "vitest";
import { buildOfficeSearchRegex } from "../src/adapters/office-adapter.js";
import { diffPageTexts } from "../src/document-diff.js";
import { buildInvisibleOcrTextStream, exportSearchablePdf } from "../src/searchable-pdf.js";
import { HwpRuntime, type RhwpModule } from "../src/worker/hwp-runtime.js";
import { pdfBytesUseType3Font, replacePageTextObject } from "../src/worker/pdfium-content-edit.js";
import {
  redactImageObjectPartially,
  redactTextObjectPartially,
} from "../src/worker/pdfium-redaction-partial.js";
import { buildLineBreakCollapsed, findCrossLineRanges } from "../src/worker/pdfium-search.js";

function makePdf(objs: string[]): Uint8Array {
  let out = "%PDF-1.7\n";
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

describe("Batch 17a: search, redaction, OCR, HWP & diff (#504, #505, #532, #536, #544, #555, #574)", () => {
  it("#504/#505: regex parity, multiline anchors, invalid regex error & cross-line collapse", () => {
    const sample = "id 900101-1234567 cat bcatb\nline2";
    const rrnRe = buildOfficeSearchRegex(r("\\d{6}-\\d{7}"), { regex: true });
    const wbRe = buildOfficeSearchRegex("\\bcat\\b", { regex: true });
    const mlRe = buildOfficeSearchRegex("^line2", { regex: true });
    expect(rrnRe ? sample.match(rrnRe) : null).toEqual(["900101-1234567"]);
    expect(wbRe ? sample.match(wbRe) : null).toEqual(["cat"]);
    expect(mlRe ? sample.match(mlRe) : null).toEqual(["line2"]);
    expect(() => buildOfficeSearchRegex("(unclosed", { regex: true })).toThrow(/Invalid regex/);

    const wrapped = "HONGGIL\r\nDONG and 계약\r\n서 inter-\nnational";
    const { text } = buildLineBreakCollapsed(wrapped);
    expect(text).toContain("HONGGILDONG");
    expect(text).toContain("계약서");
    expect(text).toContain("international");
    expect(findCrossLineRanges(wrapped, /HONGGILDONG/g, true)).toHaveLength(1);
    expect(findCrossLineRanges(wrapped, /계약서/g, true)).toHaveLength(1);
    expect(findCrossLineRanges(wrapped, /international/g, true)).toHaveLength(1);
  });

  it("#532: refuses direct text object replacement on Type 3 font PDFs", () => {
    const type3Bytes = new TextEncoder().encode("<< /Type /Font /Subtype /Type3 >>");
    expect(pdfBytesUseType3Font(type3Bytes)).toBe(true);
    expect(() => replacePageTextObject({} as never, 1, 0, 0, "ABC", {}, type3Bytes)).toThrow(
      /Type 3/,
    );
  });

  it("#536: emits rotated/CropBox OCR matrices and wraps existing content in q/Q", () => {
    const stream90 = buildInvisibleOcrTextStream(
      [{ text: "OCR", rect: { left: 0.1, top: 0.5, width: 0.2, height: 0.05 }, confidence: 0.9 }],
      600,
      800,
      {},
      { cropBox: [100, 100, 500, 700], rotation: 90 },
    );
    expect(stream90).toContain("0 1 -1 0");
    expect(stream90).toContain("3 Tr");

    const pdf = makePdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /CropBox [100 100 500 700] /Rotate 90 /Contents 4 0 R >>\nendobj\n",
      "4 0 obj\n<< /Length 21 >>\nstream\n0.5 0 0 -0.5 0 800 cm\nendstream\nendobj\n",
    ]);
    const out = new TextDecoder("latin1").decode(
      exportSearchablePdf(
        pdf,
        [
          {
            pageIndex: 0,
            language: "eng",
            elapsedMs: 1,
            words: [
              {
                text: "HELLO",
                rect: { left: 0.1, top: 0.5, width: 0.2, height: 0.05 },
                confidence: 0.95,
              },
            ],
          },
        ],
        [{ width: 600, height: 800 }],
      ),
    );
    expect(out).toContain("0 1 -1 0");
    expect(out).toContain("\nq\n");
    expect(out).toContain("\nQ\n");
  });

  it("#544: diffPageTexts sets unit=word for single line and unit=line for multi-line", () => {
    const word = diffPageTexts("서울 부산 대구", "서울 인천 대구");
    expect(word.unit).toBe("word");
    const line = diffPageTexts("서울\n부산\n대구", "서울\n인천\n대구");
    expect(line.unit).toBe("line");
  });

  it("#555: HwpRuntime uses shared office search across spans and Korean whole words", async () => {
    const mockRhwp: RhwpModule = {
      default: async () => undefined,
      // biome-ignore lint/style/useNamingConvention: External @rhwp/core constructor name
      HwpDocument: class {
        pageCount() {
          return 1;
        }
        getPageInfo() {
          return JSON.stringify({ width: 500, height: 700 });
        }
        renderPageSvg() {
          return "<svg/>";
        }
        getPageText() {
          return JSON.stringify({ text: "홍길동 당사자 홍길동 명의로 홍길동" });
        }
        getPageTextLayout() {
          return JSON.stringify({
            runs: [
              { text: "홍길", x: 10, y: 10, w: 20, h: 12 },
              { text: "동 당사자 홍길동 명의로 홍길동", x: 30, y: 10, w: 200, h: 12 },
            ],
          });
        }
        free() {}
      },
    };
    const rt = new HwpRuntime(async () => mockRhwp);
    await rt.init("/fake");
    rt.open(new Uint8Array([1, 2, 3]), "test.hwp");
    expect(rt.search("홍길동").matches).toHaveLength(3);
    expect(rt.search("당사자").matches[0]?.rects[0]?.width ?? 1).toBeLessThan(0.2);
    expect(rt.search("명의로", { wholeWord: true }).matches).toHaveLength(1);
    expect(rt.search("x*", { regex: true }).matches).toHaveLength(0);
  });

  it("#574: partial image redaction zeroes only overlapping pixels; partial text masks only covered chars", () => {
    const buf = new ArrayBuffer(4096);
    const mem = new Uint8Array(buf);
    const f32 = new Float32Array(buf);
    const pxBase = 256;
    // 4x2 BGRA image filled with white (255)
    mem.fill(255, pxBase, pxBase + 4 * 2 * 4);
    let savedBufPtr = pxBase;
    let nextPtr = 512;
    // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
    const imgPdfium = {
      HEAPU8: mem,
      HEAPF32: f32,
      _malloc: (s: number) => {
        const p = (nextPtr + 7) & ~7;
        nextPtr = p + Math.max(8, s);
        return p;
      },
      _free: () => {},
      _FPDFPageObj_GetMatrix: (_obj: number, ptr: number) => {
        const b = ptr >> 2;
        f32[b] = 100;
        f32[b + 1] = 0;
        f32[b + 2] = 0;
        f32[b + 3] = 100;
        f32[b + 4] = 0;
        f32[b + 5] = 0;
        return 1;
      },
      _FPDFImageObj_GetBitmap: () => 1,
      _FPDFBitmap_GetWidth: () => 4,
      _FPDFBitmap_GetHeight: () => 2,
      _FPDFBitmap_GetStride: () => 16,
      _FPDFBitmap_GetBuffer: () => savedBufPtr,
      _FPDFBitmap_GetFormat: () => 4,
      _FPDFBitmap_CreateEx: (_w: number, _h: number, _f: number, ptr: number) => {
        savedBufPtr = ptr;
        return 2;
      },
      _FPDFImageObj_SetBitmap: () => 1,
      _FPDFBitmap_Destroy: () => {},
    } as never;
    // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols
    const imgOk = redactImageObjectPartially(
      imgPdfium,
      10,
      { left: 0, bottom: 0, right: 100, top: 100 },
      [{ left: 0, bottom: 50, right: 25, top: 100 }],
    );
    expect(imgOk).toBe(true);
    // Top-left pixel (0,0) blackened; bottom-right pixel (3,1) preserved white!
    expect(mem[savedBufPtr]).toBe(0);
    expect(mem[savedBufPtr + (16 + 12)]).toBe(255);

    // Partial text masking: "HONG TEL" where only "HONG" sits inside redaction box.
    const tmem = new Uint8Array(8192);
    let tp = 64;
    const text = "HONG TEL";
    let writtenMasked = "";
    // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
    const txtPdfium = {
      HEAPU8: tmem,
      HEAPF64: new Float64Array(tmem.buffer),
      _malloc: (s: number) => {
        const p = (tp + 7) & ~7;
        tp = p + Math.max(8, s);
        return p;
      },
      _free: () => {},
      _FPDFTextObj_GetText: (_o: number, _tp: number, buf: number) => {
        if (buf) {
          for (let i = 0; i < text.length; i++) {
            tmem[buf + i * 2] = text.charCodeAt(i);
            tmem[buf + i * 2 + 1] = 0;
          }
          tmem[buf + text.length * 2] = 0;
          tmem[buf + text.length * 2 + 1] = 0;
        }
        return (text.length + 1) * 2;
      },
      _FPDFText_CountChars: () => text.length,
      _FPDFText_GetUnicode: (_tp: number, i: number) => text.charCodeAt(i),
      _FPDFText_GetCharBox: (
        _tp: number,
        i: number,
        l: number,
        r: number,
        b: number,
        t: number,
      ) => {
        const f = new Float64Array(tmem.buffer);
        f[l >> 3] = i * 10;
        f[r >> 3] = i * 10 + 8;
        f[b >> 3] = 100;
        f[t >> 3] = 112;
        return 1;
      },
      _FPDFText_SetText: (_o: number, ptr: number) => {
        const chars: string[] = [];
        for (let i = ptr; i + 1 < tmem.length; i += 2) {
          const c = tmem[i] | (tmem[i + 1] << 8);
          if (c === 0) break;
          chars.push(String.fromCharCode(c));
        }
        writtenMasked = chars.join("");
        return 1;
      },
    } as never;
    // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols
    const txtOk = redactTextObjectPartially(
      txtPdfium,
      1,
      1,
      { left: 0, bottom: 100, right: 80, top: 112 },
      [{ left: 0, bottom: 100, right: 40, top: 112 }],
    );
    expect(txtOk).toBe("redacted");
    expect(writtenMasked).toBe("     TEL");
  });
});

function r(s: string): string {
  return s;
}
