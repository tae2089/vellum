import { afterEach, describe, expect, it, vi } from "vitest";
import { HwpWorkerClient } from "../src/worker/hwp-worker-client.js";
import {
  buildChoiceAppearanceStream,
  readAcroFormDrFonts,
  repairChoiceAppearanceInPdf,
} from "../src/worker/pdfium-form-ap.js";
import { expandDegenerateRect } from "../src/worker/pdfium-search-rects.js";
import { installPdfFonts } from "../src/worker/pdfium-system-fonts.js";

function buildPdf(objects: string[]): Uint8Array {
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("#4055 CJK form fonts, search width, and configurable timeouts", () => {
  it("selects script-appropriate CID/CMap font resources for ko, ja, zh-CN, and zh-TW", () => {
    expect(buildChoiceAppearanceStream("서울", 160, 24)).toContain("/KFont 12 Tf");
    expect(buildChoiceAppearanceStream("東京あ", 160, 24)).toContain("/JFont 12 Tf");
    expect(buildChoiceAppearanceStream("北京", 160, 24)).toContain("/CFont 12 Tf");
    expect(buildChoiceAppearanceStream("繁體", 160, 24)).toContain("/TFont 12 Tf");
  });

  it("reuses existing /AcroForm /DR /Font entries in repairChoiceAppearanceInPdf", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /DR << /Font << /Helv 5 0 R /JFont 6 0 R >> >> >> >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Annots [4 0 R] >>",
      "<< /Type /Annot /Subtype /Widget /FT /Ch /Rect [10 10 150 34] /T (city) >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      "<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiKakuGo-W5 /Encoding /UniJIS-UTF16-H /DescendantFonts [7 0 R] >>",
      "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiKakuGo-W5 >>",
    ]);
    const drFonts = readAcroFormDrFonts(
      1,
      new Map([
        [
          1,
          "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /DR << /Font << /Helv 5 0 R /JFont 6 0 R >> >> >> >>",
        ],
      ]),
    );
    expect(drFonts.get("/Helv")).toBe(5);
    expect(drFonts.get("/JFont")).toBe(6);

    const out = new TextDecoder("latin1").decode(
      repairChoiceAppearanceInPdf(pdf, {
        pageIndex: 0,
        annotIndex: 0,
        displayLabel: "東京あ",
      }),
    );
    expect(out).toContain("/Resources << /Font << /JFont 6 0 R >> >>");
    expect(out).not.toContain("/FontDescriptor /FontName /HeiseiKakuGo-W5");
  });

  it("estimates degenerate rect width using fullwidth CJK vs Latin ratios", () => {
    const makePdfium = (codes: number[]) =>
      // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
      ({
        HEAPF32: new Float32Array(16),
        _FPDFText_GetFontSize: () => 10,
        _FPDFText_GetUnicode: (_tp: number, idx: number) => codes[idx] ?? 0,
      }) as never;
    // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

    const latin = expandDegenerateRect(makePdfium([0x41, 0x42, 0x43]), 1, 0, 3, 10, 20, 10, 30, 0);
    const cjk = expandDegenerateRect(
      makePdfium([0xac00, 0xb098, 0xb2e4]),
      1,
      0,
      3,
      10,
      20,
      10,
      30,
      0,
    );
    expect(latin.right - latin.left).toBeCloseTo(18, 4);
    expect(cjk.right - cjk.left).toBeCloseTo(30, 4);
  });

  it("honors configured HwpWorkerClient init and request timeouts", async () => {
    vi.useFakeTimers();
    const workers: Array<{
      terminate: ReturnType<typeof vi.fn>;
      postMessage: (m: unknown) => void;
    }> = [];
    vi.stubGlobal(
      "Worker",
      class {
        terminate = vi.fn();
        onmessage = null;
        onerror = null;
        constructor() {
          workers.push(this);
        }
        postMessage() {}
      },
    );

    const client = new HwpWorkerClient({ initTimeoutMs: 200, requestTimeoutMs: 150 });
    const pending = client.init("https://example.invalid/wasm");
    const assertion = expect(pending).rejects.toMatchObject({
      code: "HWP_INIT_TIMEOUT",
      details: { timeoutMs: 200 },
    });
    await vi.advanceTimersByTimeAsync(199);
    expect(workers[0]?.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await assertion;
  });

  it("honors custom fetchTimeoutMs in installPdfFonts", async () => {
    vi.useFakeTimers();
    let aborted = false;
    vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    });

    // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
    const pdfium = {
      _FPDF_SetSystemFontInfo: vi.fn(),
      addFunction: vi.fn(() => 1),
      removeFunction: vi.fn(),
      _malloc: vi.fn(() => 16),
      _free: vi.fn(),
      HEAP32: new Int32Array(32),
      HEAPU8: new Uint8Array(128),
    } as never;
    // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

    const task = installPdfFonts(pdfium, "https://example.invalid/fonts", undefined, 250);
    await vi.advanceTimersByTimeAsync(249);
    expect(aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const cleanup = await task;
    expect(aborted).toBe(true);
    cleanup?.();
  });
});
