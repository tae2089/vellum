import { beforeAll, describe, expect, it, vi } from "vitest";
import { VellumError } from "../src/errors.js";
import {
  buildInvisibleOcrTextStream,
  exportSearchablePdf,
  LazyWasmOcrProvider,
} from "../src/searchable-pdf.js";
import { assertPreservedCatalogFeatures } from "../src/searchable-pdf-dict.js";
import {
  buildClassicPdf,
  buildObjStmPdf,
  countDarkPixels,
  inspectPageText,
  loadLocalPdfium,
  readBookmarkAndAnnotCounts,
  type TestPdfium,
} from "./helpers/phase96-2-pdfium.js";

function makeInheritedResourcesImagePdf(): Uint8Array {
  // 100x100 RGB all-black image XObject (/Im0) inherited from ancestor /Pages node.
  const draw = "q 400 0 0 400 100 200 cm /Im0 Do Q";
  const imgData = "\x00".repeat(10 * 10 * 3);
  return buildClassicPdf([
    { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
    {
      id: 2,
      body: "<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /XObject << /Im0 5 0 R >> >> >>",
    },
    { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R >>" },
    { id: 4, body: `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream` },
    {
      id: 5,
      body: `<< /Type /XObject /Subtype /Image /Width 10 /Height 10 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${imgData.length} >>\nstream\n${imgData}\nendstream`,
    },
  ]);
}

function makeGrandparentIndirectResourcesPdf(): Uint8Array {
  const draw = "q 0 0 0 rg 100 200 200 100 re f Q BT /F1 18 Tf 100 500 Td (OrigTitle) Tj ET";
  return buildClassicPdf([
    { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
    { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 2 /Resources 6 0 R >>" },
    { id: 3, body: "<< /Type /Pages /Parent 2 0 R /Kids [4 0 R 5 0 R] /Count 2 >>" },
    { id: 4, body: "<< /Type /Page /Parent 3 0 R /MediaBox [0 0 600 800] /Contents 8 0 R >>" },
    { id: 5, body: "<< /Type /Page /Parent 3 0 R /MediaBox [0 0 600 800] /Contents 8 0 R >>" },
    { id: 6, body: "<< /Font 7 0 R >>" },
    { id: 7, body: "<< /F1 9 0 R >>" },
    { id: 8, body: `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream` },
    { id: 9, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" },
  ]);
}

function makeIndirectContentsArrayPdf(): Uint8Array {
  const part1 = "q 0 0 0 rg 100 200 120 80 re f Q";
  const part2 = "BT /F1 20 Tf 100 400 Td (KeepOriginal) Tj ET";
  return buildClassicPdf([
    { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
    { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
    {
      id: 3,
      body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 8 0 R >> >> /Contents 4 0 R >>",
    },
    { id: 4, body: "[5 0 R % part one\n 6 0 R]" },
    { id: 5, body: `<< /Length ${part1.length} >>\nstream\n${part1}\nendstream` },
    { id: 6, body: `<< /Length ${part2.length} >>\nstream\n${part2}\nendstream` },
    { id: 8, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" },
  ]);
}

function makeObjStmFormBookmarkPdf(): Uint8Array {
  const draw = "q 0 0 0 rg 50 600 200 80 re f Q";
  return buildObjStmPdf(
    [
      { id: 1, body: "<< /Type /Catalog /Pages 2 0 R /AcroForm 6 0 R /Outlines 8 0 R >>" },
      { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      {
        id: 3,
        body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Annots [7 0 R] >>",
      },
      { id: 6, body: "<< /Fields [7 0 R] >>" },
      {
        id: 7,
        body: "<< /Type /Annot /Subtype /Widget /FT /Tx /T (FullName) /V (SyntheticUser) /Rect [50 400 250 430] /P 3 0 R >>",
      },
      { id: 8, body: "<< /Type /Outlines /First 9 0 R /Last 9 0 R /Count 1 >>" },
      { id: 9, body: "<< /Title (Chapter 1) /Parent 8 0 R /Dest [3 0 R /Fit] >>" },
    ],
    [{ id: 4, body: `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream` }],
  );
}

describe("Phase 96-2: searchable PDF & OCR fixes (#1419, #1420, #1436, #1437)", () => {
  let pdfium: TestPdfium | null = null;

  beforeAll(async () => {
    pdfium = await loadLocalPdfium();
  });

  it("#1437 clears cached loadRuntime promise on rejection so subsequent calls retry", async () => {
    let calls = 0;
    const recognize = vi.fn(async () => [
      {
        text: "Recovered",
        rect: { left: 0.1, top: 0.2, width: 0.3, height: 0.04 },
        confidence: 0.9,
      },
    ]);
    const loadRuntime = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("transient network error");
      return { recognize };
    });
    const provider = new LazyWasmOcrProvider({ loadRuntime });
    const input = { pageIndex: 0, pageWidth: 600, pageHeight: 800, imageData: new Uint8Array([1]) };

    await expect(provider.recognizePage(input)).rejects.toThrow("transient network error");
    const ok1 = await provider.recognizePage(input);
    const ok2 = await provider.recognizePage(input);
    expect(ok1.words[0]?.text).toBe("Recovered");
    expect(ok2.words[0]?.text).toBe("Recovered");
    expect(loadRuntime).toHaveBeenCalledTimes(2);
    expect(recognize).toHaveBeenCalledTimes(2);
  });

  it("#1437 retries after synchronous throw and ignores stale rejection after dispose()", async () => {
    let attempt = 0;
    let rejectFirst: ((err: Error) => void) | undefined;
    const dispose = vi.fn();
    const recognize = vi.fn(async () => []);
    const provider = new LazyWasmOcrProvider({
      loadRuntime: () => {
        attempt += 1;
        if (attempt === 1) throw new Error("sync failure");
        if (attempt === 2) {
          return new Promise((_res, rej) => {
            rejectFirst = rej;
          });
        }
        return Promise.resolve({ recognize, dispose });
      },
    });
    const input = { pageIndex: 0, pageWidth: 600, pageHeight: 800, imageData: new Uint8Array([1]) };

    await expect(provider.recognizePage(input)).rejects.toThrow("sync failure");
    const inflight = provider.recognizePage(input);
    provider.dispose();
    const recovered = await provider.recognizePage(input);
    expect(recovered.pageIndex).toBe(0);
    rejectFirst?.(new Error("stale rejection"));
    await expect(inflight).rejects.toThrow("stale rejection");
    // Attempt 3's cached runtime must remain intact (not cleared by stale attempt 2 rejection).
    await provider.recognizePage(input);
    expect(attempt).toBe(3);
  });

  it("#1436 emits Tz horizontal scaling and /DW 1000 matching OCR word bbox width", () => {
    const stream = buildInvisibleOcrTextStream(
      [
        { text: "TEST", rect: { left: 0.1, top: 0.2, width: 0.4, height: 0.05 }, confidence: 0.95 },
        {
          text: "BADNAN",
          rect: { left: 0.1, top: 0.3, width: 0.2, height: 0.05 },
          confidence: Number.NaN,
        },
      ],
      600,
      800,
    );
    expect(stream).toContain("Tz");
    expect(stream).toContain("q\n");
    expect(stream).toContain("\nQ");
    expect(stream).not.toContain("004200410044004E0041004E");

    const exported = exportSearchablePdf(
      makeInheritedResourcesImagePdf(),
      [
        {
          pageIndex: 0,
          words: [
            {
              text: "TEST",
              rect: { left: 0.1, top: 0.2, width: 0.4, height: 0.05 },
              confidence: 0.95,
            },
          ],
        },
      ],
      [{ width: 600, height: 800 }],
    );
    const latin = new TextDecoder("latin1").decode(exported);
    expect(latin).toContain("/DW 1000");

    if (!pdfium) return;
    for (const word of ["TEST", "Invoice", "영수증", "SearchableToken", "iiiiii"]) {
      const base = buildClassicPdf([
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>" },
      ]);
      const out = exportSearchablePdf(
        base,
        [
          {
            pageIndex: 0,
            words: [
              {
                text: word,
                rect: { left: 0.1, top: 0.2, width: 0.4, height: 0.05 },
                confidence: 0.99,
              },
            ],
          },
        ],
        [{ width: 600, height: 800 }],
      );
      const info = inspectPageText(pdfium, out);
      expect(info.text).toContain(word);
      expect(info.looseNormWidth).toBeGreaterThan(0.395);
      expect(info.looseNormWidth).toBeLessThan(0.405);
      expect(info.tightNormWidth).toBeGreaterThan(0.33);
      expect(info.tightNormWidth).toBeLessThan(0.405);
    }

    // Verify rotated pages (90/180/270) also match input OCR word width in PDFium.
    for (const rot of [90, 180, 270] as const) {
      const base = buildClassicPdf([
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { id: 3, body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Rotate ${rot} >>` },
      ]);
      const out = exportSearchablePdf(
        base,
        [
          {
            pageIndex: 0,
            words: [
              {
                text: "ROTATE",
                rect: { left: 0.1, top: 0.2, width: 0.4, height: 0.05 },
                confidence: 0.99,
              },
            ],
          },
        ],
        [{ width: 600, height: 800 }],
      );
      const info = inspectPageText(pdfium, out);
      expect(info.text).toContain("ROTATE");
      if (rot === 180) {
        expect(info.looseNormWidth).toBeGreaterThan(0.395);
        expect(info.looseNormWidth).toBeLessThan(0.405);
      }
    }
  });

  it("#1419 preserves original content when /Resources is inherited from /Pages or grandparent", () => {
    const inherited = makeInheritedResourcesImagePdf();
    const out1 = exportSearchablePdf(
      inherited,
      [
        {
          pageIndex: 0,
          words: [
            {
              text: "ScanOcr",
              rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
              confidence: 0.95,
            },
          ],
        },
      ],
      [{ width: 600, height: 800 }],
    );
    const out1Text = new TextDecoder("latin1").decode(out1);
    expect(out1Text).toContain("/XObject << /Im0 5 0 R >>");

    const gp = makeGrandparentIndirectResourcesPdf();
    const out2 = exportSearchablePdf(
      gp,
      [
        {
          pageIndex: 0,
          words: [
            {
              text: "GrandOcr",
              rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
              confidence: 0.95,
            },
          ],
        },
      ],
      [
        { width: 600, height: 800 },
        { width: 600, height: 800 },
      ],
    );

    if (!pdfium) return;
    const beforeDark1 = countDarkPixels(pdfium, inherited);
    const afterDark1 = countDarkPixels(pdfium, out1);
    expect(beforeDark1).toBeGreaterThan(100_000);
    expect(afterDark1).toBe(beforeDark1);
    expect(inspectPageText(pdfium, out1).text).toContain("ScanOcr");

    const beforeDark2 = countDarkPixels(pdfium, gp, 0);
    const afterDark2 = countDarkPixels(pdfium, out2, 0);
    expect(beforeDark2).toBeGreaterThan(10_000);
    expect(afterDark2).toBe(beforeDark2);
    expect(inspectPageText(pdfium, out2, 0).text).toContain("OrigTitle");
    expect(inspectPageText(pdfium, out2, 0).text).toContain("GrandOcr");
    // Unmodified sibling page 1 sharing inherited /Resources must remain intact.
    expect(countDarkPixels(pdfium, out2, 1)).toBe(countDarkPixels(pdfium, gp, 1));
  });

  it("#1419 flattens indirect /Contents array reference and strips inline array comments", () => {
    const src = makeIndirectContentsArrayPdf();
    const out = exportSearchablePdf(
      src,
      [
        {
          pageIndex: 0,
          words: [
            {
              text: "ArrayOcr",
              rect: { left: 0.1, top: 0.1, width: 0.25, height: 0.04 },
              confidence: 0.95,
            },
          ],
        },
      ],
      [{ width: 600, height: 800 }],
    );
    const latin = new TextDecoder("latin1").decode(out);
    expect(latin).toMatch(/\/Contents \[\d+ 0 R 5 0 R 6 0 R \d+ 0 R \d+ 0 R\]/);

    if (!pdfium) return;
    const beforeDark = countDarkPixels(pdfium, src);
    const afterDark = countDarkPixels(pdfium, out);
    expect(beforeDark).toBeGreaterThan(5_000);
    expect(afterDark).toBe(beforeDark);
    const extracted = inspectPageText(pdfium, out).text;
    expect(extracted).toContain("KeepOriginal");
    expect(extracted).toContain("ArrayOcr");
  });

  it("#1420 preserves AcroForm fields and /Outlines bookmarks on /ObjStm PDFs", () => {
    const src = makeObjStmFormBookmarkPdf();
    const out = exportSearchablePdf(
      src,
      [
        {
          pageIndex: 0,
          words: [
            {
              text: "ObjStmOcr",
              rect: { left: 0.1, top: 0.2, width: 0.3, height: 0.05 },
              confidence: 0.95,
            },
          ],
        },
      ],
      [{ width: 600, height: 800 }],
    );
    const latin = new TextDecoder("latin1").decode(out);
    expect(latin).toContain("/AcroForm 6 0 R");
    expect(latin).toContain("/Outlines 8 0 R");
    expect(latin).toContain("/T (FullName)");
    expect(latin).toContain("/Title (Chapter 1)");
    expect(latin).not.toContain("/Prev ");

    if (!pdfium) return;
    const beforeMeta = readBookmarkAndAnnotCounts(pdfium, src);
    const afterMeta = readBookmarkAndAnnotCounts(pdfium, out);
    expect(beforeMeta.bookmarkTitle).toBe("Chapter 1");
    expect(beforeMeta.widgetCount).toBe(1);
    expect(afterMeta.bookmarkTitle).toBe("Chapter 1");
    expect(afterMeta.widgetCount).toBe(1);
    expect(countDarkPixels(pdfium, out)).toBe(countDarkPixels(pdfium, src));
    expect(inspectPageText(pdfium, out).text).toContain("ObjStmOcr");
  });

  it("#1420 fails closed with VellumError if /ObjStm is corrupted or catalog features are dropped", () => {
    const broken = new TextEncoder().encode(
      [
        "%PDF-1.5",
        "1 0 obj << /Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /Length 4 >>\nstream\nxxxx\nendstream\nendobj",
        "2 0 obj << /Type /XRef /Size 3 /Root 1 0 R /W [1 2 1] /Length 9 >>\nstream\n\x00\x00\x00\x00\x00\x00\x00\x00\x00\nendstream\nendobj",
        "startxref\n110\n%%EOF\n",
      ].join("\n"),
    );
    expect(() =>
      exportSearchablePdf(
        broken,
        [
          {
            pageIndex: 0,
            words: [
              {
                text: "Fail",
                rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.04 },
                confidence: 0.9,
              },
            ],
          },
        ],
        [{ width: 600, height: 800 }],
      ),
    ).toThrow(VellumError);

    expect(() =>
      assertPreservedCatalogFeatures(
        "<< /Type /Catalog /AcroForm 6 0 R /Outlines 8 0 R >>",
        "<< /Type /Catalog /Outlines 8 0 R >>",
        new Set([1, 6, 8]),
      ),
    ).toThrow(VellumError);

    expect(() =>
      assertPreservedCatalogFeatures(
        "<< /Type /Catalog /AcroForm 6 0 R /Outlines 8 0 R >>",
        "<< /Type /Catalog /AcroForm 6 0 R /Outlines 8 0 R >>",
        new Set([1, 6]),
      ),
    ).toThrow(VellumError);
  });
});
