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
  VellumError,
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

describe.each(["qr", "code128"] as const)("#4183 %s PDF stamp placement", (kind) => {
  const base = createPdfFromMarkdown("# Barcode placement");
  const placement = { kind, pageIndex: 0, payload: "A", x: 0, y: 0, width: 100, height: 100 };

  it.each([
    ["NaN x", { x: Number.NaN }],
    ["negative infinity in x", { x: Number.NEGATIVE_INFINITY }],
    ["infinite y", { y: Number.POSITIVE_INFINITY }],
    ["infinite width", { width: Number.POSITIVE_INFINITY }],
    ["NaN height", { height: Number.NaN }],
    ["zero width", { width: 0 }],
    ["zero height", { height: 0 }],
    ["negative width", { width: -100 }],
    ["negative height", { height: -100 }],
    ["an overflowing right edge", { x: Number.MAX_VALUE, width: Number.MAX_VALUE }],
    ["an overflowing top edge", { y: Number.MAX_VALUE, height: Number.MAX_VALUE }],
  ] as const)("rejects %s before producing a PDF", (_scenario, invalid) => {
    const stamp = () => stampBarcodeOnPdf(base, { ...placement, ...invalid });
    expect(stamp).toThrow(VellumError);
    expect(stamp).toThrow(expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }));
  });

  it.each([0, -8])("accepts finite placement at x=%s and y=0", (x) => {
    const stamped = stampBarcodeOnPdf(base, { ...placement, x });
    const appended = decodeRawLatin1(stamped.subarray(base.length));
    expect(appended).toContain(`${x} 0 100 100 re f`);
    expect(appended).toMatch(/0 g\n-?[0-9.]+ -?[0-9.]+ [0-9.]+ [0-9.]+ re f/);
  });
});

describe("rectangular QR placement (#4182)", () => {
  it.each([
    { width: 100, height: 50, firstCell: "29.00 44.00 2.00 2.00 re f" },
    { width: 50, height: 100, firstCell: "4.00 69.00 2.00 2.00 re f" },
    { width: 50, height: 50, firstCell: "4.00 44.00 2.00 2.00 re f" },
  ])("centers square modules in a $width by $height region", ({ width, height, firstCell }) => {
    const base = createPdfFromMarkdown("# Barcode placement");
    const stamped = stampBarcodeOnPdf(base, {
      kind: "qr",
      pageIndex: 0,
      payload: "A",
      x: 0,
      y: 0,
      width,
      height,
    });
    const appended = decodeRawLatin1(stamped.subarray(base.length));
    expect(appended).toContain(`1 g\n0 0 ${width} ${height} re f`);
    const darkOps = appended.split("\n0 g\n")[1]?.split("\nQ\n")[0] ?? "";
    expect(darkOps.split("\n")[0]).toBe(firstCell);
    const cells = [
      ...darkOps.matchAll(
        /^(\d+(?:\.\d+)?) (\d+(?:\.\d+)?) (\d+(?:\.\d+)?) (\d+(?:\.\d+)?) re f$/gm,
      ),
    ];
    expect(cells).toHaveLength(darkOps.split("\n").length);
    expect(cells.length).toBeGreaterThan(100);
    for (const [, x, y, cellWidth, cellHeight] of cells) {
      expect(Number(cellWidth)).toBe(2);
      expect(Number(cellHeight)).toBe(2);
      expect(Number(x)).toBeGreaterThanOrEqual((width - 50) / 2 + 4);
      expect(Number(y)).toBeGreaterThanOrEqual((height - 50) / 2 + 4);
      expect(Number(x) + Number(cellWidth)).toBeLessThanOrEqual((width + 50) / 2 - 4);
      expect(Number(y) + Number(cellHeight)).toBeLessThanOrEqual((height + 50) / 2 - 4);
    }
  });
});
