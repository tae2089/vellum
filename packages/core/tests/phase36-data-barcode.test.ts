import { describe, expect, it } from "vitest";
import { VellumError } from "../src/errors.js";
import {
  createPdfFromMarkdown,
  encodeCode128B,
  encodeQrCode,
  extractStructuredData,
  stampBarcodeOnPdf,
  structuredDataToJson,
  type TextSpanBox,
  tableToCsv,
} from "../src/index.js";
import { decodeRawLatin1 } from "../src/pdf-raw-latin1.js";

describe("phase 36.3 structured data extraction & vector barcode/QR", () => {
  it("extracts aligned tables and key-value pairs into CSV and JSON", () => {
    const spans: TextSpanBox[] = [
      { pageIndex: 0, text: "Invoice No: INV-2026-042", x: 40, y: 60, width: 150, height: 12 },
      { pageIndex: 0, text: "Vendor:", x: 40, y: 80, width: 45, height: 12 },
      { pageIndex: 0, text: "Vellum Labs", x: 110, y: 80, width: 70, height: 12 },
      { pageIndex: 0, text: "Item", x: 40, y: 120, width: 40, height: 12 },
      { pageIndex: 0, text: "Qty", x: 200, y: 120, width: 30, height: 12 },
      { pageIndex: 0, text: "Price", x: 280, y: 120, width: 40, height: 12 },
      { pageIndex: 0, text: "SDK, Pro", x: 40, y: 140, width: 55, height: 12 },
      { pageIndex: 0, text: "2", x: 200, y: 140, width: 10, height: 12 },
      { pageIndex: 0, text: "$500", x: 280, y: 140, width: 35, height: 12 },
    ];
    const res = extractStructuredData(spans);
    expect(res.keyValues).toEqual([
      { pageIndex: 0, key: "Invoice No", value: "INV-2026-042" },
      { pageIndex: 0, key: "Vendor", value: "Vellum Labs" },
    ]);
    expect(res.tables).toHaveLength(1);
    const firstTable = res.tables[0];
    if (!firstTable) throw new Error("Expected extracted table");
    expect(tableToCsv(firstTable)).toBe('Item,Qty,Price\n"SDK, Pro",2,$500');
    expect(JSON.parse(structuredDataToJson(res)).tables).toHaveLength(1);
  });

  it("encodes valid Code 128B bars and pure-TS QR Code v1-v4 matrices", () => {
    const code = encodeCode128B("VEL-765");
    expect(code.modules.slice(0, 10).every((m) => m === 0)).toBe(true);
    expect(code.modules.slice(-10).every((m) => m === 0)).toBe(true);
    expect(code.svg).toContain("<svg");
    expect(code.checksum).toBeGreaterThanOrEqual(0);
    expect(code.checksum).toBeLessThan(103);

    const qr1 = encodeQrCode("https://vellum.dev");
    expect(qr1.version).toBe(2); // 18 bytes > 17 (v1) -> v2 (25x25)
    expect(qr1.size).toBe(25);
    expect(qr1.matrix[0]?.[0]).toBe(true); // top-left finder corner
    expect(qr1.matrix[0]?.[qr1.size - 1]).toBe(true); // top-right finder corner
    expect(qr1.matrix[qr1.size - 1]?.[0]).toBe(true); // bottom-left finder corner
    expect(qr1.svg).toContain("<rect");
  });

  it("stamps vector QR and Code 128B operators onto a PDF page", () => {
    const base = createPdfFromMarkdown("# Invoice INV-2026-042");
    const withQr = stampBarcodeOnPdf(base, {
      kind: "qr",
      payload: "https://vellum.dev/inv/42",
      pageIndex: 0,
      x: 440,
      y: 660,
      width: 96,
      height: 96,
    });
    const withBoth = stampBarcodeOnPdf(withQr, {
      kind: "code128",
      payload: "INV-2026-042",
      pageIndex: 0,
      x: 60,
      y: 660,
      width: 220,
      height: 48,
    });
    const raw = decodeRawLatin1(withBoth);
    expect(raw).toContain("re f");
    expect(raw).toContain("/Contents [");
  });

  it("#4184 writes small Code 128 geometry as positive PDF decimal operands", () => {
    const width = 1e-9;
    const raw = decodeRawLatin1(
      stampBarcodeOnPdf(createPdfFromMarkdown("# Invoice"), {
        kind: "code128",
        payload: "A",
        pageIndex: 0,
        x: -2e-10,
        y: 1e-10,
        width,
        height: 1e-10,
      }),
    );
    const stamp = raw.slice(raw.lastIndexOf("\n1 g\n") + 5, raw.lastIndexOf("\nQ\nendstream"));
    const [background, color, ...bars] = stamp.trim().split("\n");
    expect(background).toBe("-0.0000000002 0.0000000001 0.000000001 0.0000000001 re f");
    expect(color).toBe("0 g");
    expect(bars.length).toBeGreaterThan(0);
    for (const bar of bars) {
      expect(bar).toMatch(/^-?[0-9]+\.[0-9]+ 0\.0000000001 0\.[0-9]+ 0\.0000000001 re f$/);
      expect(Number(bar.split(" ")[2])).toBeGreaterThan(0);
    }
  });

  it.each([
    { width: Number.MIN_VALUE },
    { width: 0 },
    { width: -1 },
    { height: Number.MIN_VALUE },
    { x: 2 ** 30 },
    { y: 2 ** 30 },
    { width: Number.POSITIVE_INFINITY },
    { x: Number.NaN },
  ])("#4184 reports unrepresentable Code 128 geometry %o", (overrides) => {
    const operation = () =>
      stampBarcodeOnPdf(createPdfFromMarkdown("# Invoice"), {
        kind: "code128",
        payload: "A",
        pageIndex: 0,
        x: 0,
        y: 0,
        width: 10,
        height: 20,
        ...overrides,
      });
    expect(operation).toThrow(VellumError);
    expect(operation).toThrow(expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }));
  });
});
