import { encodeQrCode, type QrCodeResult } from "./barcode-qr-matrix.js";
import { VellumError } from "./errors.js";
import {
  appendIncrementalPdfUpdate,
  encodePdfStreamObject,
  loadEditablePdfContext,
  wrapPageContentsWithOverlay,
} from "./pdf-page-tree.js";
import { encodeRawLatin1 } from "./pdf-raw-latin1.js";

export { encodeQrCode, type QrCodeResult };

// Standard ISO/IEC 15417 Code 128 bar/space width patterns (indices 0..106)
const CODE128_PATTERNS: readonly string[] = [
  "212222",
  "222122",
  "222221",
  "121223",
  "121322",
  "131222",
  "122213",
  "122312",
  "132212",
  "221213",
  "221312",
  "231212",
  "112232",
  "122132",
  "122231",
  "113222",
  "123122",
  "123221",
  "223211",
  "221132",
  "221231",
  "213212",
  "223112",
  "312131",
  "311222",
  "321122",
  "321221",
  "312212",
  "322112",
  "322211",
  "212123",
  "212321",
  "232121",
  "111323",
  "131123",
  "131321",
  "112313",
  "132113",
  "132311",
  "211313",
  "231113",
  "231311",
  "112133",
  "112331",
  "132131",
  "113123",
  "113321",
  "133121",
  "313121",
  "211331",
  "231131",
  "213113",
  "213311",
  "213131",
  "311123",
  "311321",
  "331121",
  "312113",
  "312311",
  "332111",
  "314111",
  "221411",
  "431111",
  "111224",
  "111422",
  "121124",
  "121421",
  "141122",
  "141221",
  "112214",
  "112412",
  "122114",
  "122411",
  "142112",
  "142211",
  "241211",
  "221114",
  "413111",
  "241112",
  "134111",
  "111242",
  "121142",
  "121241",
  "114212",
  "124112",
  "124211",
  "411212",
  "421112",
  "421211",
  "212141",
  "214121",
  "412121",
  "111143",
  "111341",
  "131141",
  "114113",
  "114311",
  "411113",
  "411311",
  "113141",
  "114131",
  "311141",
  "411131",
  "211412",
  "211214",
  "211232",
  "2331112",
];

export interface Code128Result {
  modules: number[];
  widthModules: number;
  checksum: number;
  svg: string;
}

function expandCode128Modules(values: readonly number[], quiet = 10): number[] {
  const modules: number[] = new Array(quiet).fill(0);
  for (const v of values) {
    const pat = CODE128_PATTERNS[v] ?? "";
    for (let i = 0; i < pat.length; i++) {
      const w = Number.parseInt(pat[i] ?? "0", 10);
      const bit = i % 2 === 0 ? 1 : 0;
      for (let k = 0; k < w; k++) modules.push(bit);
    }
  }
  for (let k = 0; k < quiet; k++) modules.push(0);
  return modules;
}

function renderCode128Svg(modules: readonly number[]): string {
  const rects: string[] = [];
  let x = 0;
  while (x < modules.length) {
    if (modules[x] === 1) {
      const start = x;
      while (x < modules.length && modules[x] === 1) x += 1;
      rects.push(`<rect x="${start}" y="0" width="${x - start}" height="48" fill="#000"/>`);
    } else {
      x += 1;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${modules.length} 48" shape-rendering="crispEdges"><rect width="${modules.length}" height="48" fill="#fff"/>${rects.join("")}</svg>`;
}

/** Encodes printable ASCII text (32..126) as ISO/IEC 15417 Code 128B with modulo-103 checksum. */
export function encodeCode128B(payload: string): Code128Result {
  const values: number[] = [104]; // Start B
  let sum = 104;
  for (let i = 0; i < payload.length; i++) {
    const code = payload.charCodeAt(i);
    if (code < 32 || code > 126) {
      throw new Error(`Code 128B supports printable ASCII only (got char code ${code}).`);
    }
    const v = code - 32;
    values.push(v);
    sum += v * (i + 1);
  }
  const checksum = sum % 103;
  values.push(checksum, 106); // Stop
  const modules = expandCode128Modules(values);
  return { modules, widthModules: modules.length, checksum, svg: renderCode128Svg(modules) };
}

export interface BarcodeStampOptions {
  kind: "code128" | "qr";
  payload: string;
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

// PDF content operands are decimal numbers, with no exponent notation.
function pdfDecimal(value: number): string {
  const [coefficient, exponent] = String(Math.abs(value)).split("e");
  if (exponent === undefined) return String(value);
  const [integer, fraction = ""] = coefficient.split(".");
  const digits = integer + fraction;
  const point = integer.length + Number(exponent);
  const sign = value < 0 ? "-" : "";
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits.padEnd(point, "0")}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

function code128GeometryError(): VellumError {
  return new VellumError(
    "PAGE_OPERATION_FAILED",
    "Code 128 geometry cannot represent distinct bars and spaces in the PDF.",
  );
}

function buildCode128Ops(opts: BarcodeStampOptions): string {
  const { x, y, width, height } = opts;
  // PDFium stores path coordinates as single-precision floats. The sum of
  // the rounded operands must still advance to a distinct rectangle edge.
  const left = Math.fround(x);
  const bottom = Math.fround(y);
  const right = Math.fround(left + Math.fround(width));
  const top = Math.fround(bottom + Math.fround(height));
  if (!Number.isFinite(right) || !Number.isFinite(top) || !(left < right && bottom < top)) {
    throw code128GeometryError();
  }

  const code = encodeCode128B(opts.payload);
  const moduleWidth = width / code.widthModules;
  const pdfY = pdfDecimal(y);
  const pdfHeight = pdfDecimal(height);
  const ops = [
    "q",
    "1 g",
    `${pdfDecimal(x)} ${pdfY} ${pdfDecimal(width)} ${pdfHeight} re f`,
    "0 g",
  ];
  let previousRight = left;
  let i = 0;
  while (i < code.modules.length) {
    if (code.modules[i] === 1) {
      const start = i;
      while (i < code.modules.length && code.modules[i] === 1) i += 1;
      const barX = x + start * moduleWidth;
      const barWidth = (i - start) * moduleWidth;
      const barLeft = Math.fround(barX);
      const barRight = Math.fround(barLeft + Math.fround(barWidth));
      if (!(previousRight < barLeft && barLeft < barRight && barRight < right)) {
        throw code128GeometryError();
      }
      previousRight = barRight;
      ops.push(`${pdfDecimal(barX)} ${pdfY} ${pdfDecimal(barWidth)} ${pdfHeight} re f`);
    } else {
      i += 1;
    }
  }
  ops.push("Q");
  return ops.join("\n");
}

function appendQrOps(ops: string[], opts: BarcodeStampOptions): void {
  const qr = encodeQrCode(opts.payload);
  const quiet = 2;
  const total = qr.size + quiet * 2;
  const side = Math.min(opts.width, opts.height);
  const cell = side / total;
  const x = opts.x + (opts.width - side) / 2;
  const y = opts.y + (opts.height - side) / 2;
  const cellSize = cell.toFixed(2);
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.matrix[r]?.[c]) {
        const rx = x + (c + quiet) * cell;
        const ry = y + (total - 1 - (r + quiet)) * cell;
        ops.push(`${rx.toFixed(2)} ${ry.toFixed(2)} ${cellSize} ${cellSize} re f`);
      }
    }
  }
}

function buildVectorOps(opts: BarcodeStampOptions): string {
  if (opts.kind === "code128") return buildCode128Ops(opts);
  const ops: string[] = [
    "q",
    "1 g",
    `${opts.x} ${opts.y} ${opts.width} ${opts.height} re f`,
    "0 g",
  ];
  appendQrOps(ops, opts);
  ops.push("Q");
  return ops.join("\n");
}

/**
 * Stamps a crisp vector Code 128B barcode or QR Code onto `options.pageIndex`
 * in page-tree order, isolating prior graphics transforms and preserving indirect
 * `/Contents` arrays via an incremental PDF update (#788, #789, #790, #797).
 * QR codes, including their quiet zone, occupy the largest square centered
 * within the supplied rectangle. The white stamp backing fills the rectangle.
 * @throws {VellumError} PAGE_OPERATION_FAILED if the stamp bounds are not
 * finite or its width or height is not positive.
 */
export function stampBarcodeOnPdf(pdfBytes: Uint8Array, options: BarcodeStampOptions): Uint8Array {
  const ctx = loadEditablePdfContext(pdfBytes, "stamp barcode");
  const targetPage = ctx.pages[options.pageIndex];
  if (!targetPage) {
    throw new VellumError("INVALID_PAGE_INDEX", `Page index ${options.pageIndex} not found.`, {
      details: { pageIndex: options.pageIndex },
    });
  }
  const origPageDict = ctx.objMap.get(targetPage.objNum);
  if (!origPageDict) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Page object ${targetPage.objNum} is not directly accessible.`,
    );
  }

  const { x, y, width, height } = options;
  if (
    ![x, y, width, height].every(Number.isFinite) ||
    width <= 0 ||
    height <= 0 ||
    !Number.isFinite(x + width) ||
    !Number.isFinite(y + height)
  ) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Barcode placement requires finite bounds and positive width and height.",
      { details: { x, y, width, height } },
    );
  }

  let nextId = ctx.nextId;
  const qStreamId = nextId++;
  const bigQStreamId = nextId++;
  const stampStreamId = nextId++;
  const updatedPageDict = wrapPageContentsWithOverlay(
    origPageDict,
    ctx.objMap,
    stampStreamId,
    qStreamId,
    bigQStreamId,
  );

  const newObjects = [
    { id: qStreamId, bytes: encodePdfStreamObject(qStreamId, "<< >>", encodeRawLatin1("q\n")) },
    {
      id: bigQStreamId,
      bytes: encodePdfStreamObject(bigQStreamId, "<< >>", encodeRawLatin1("\nQ\n")),
    },
    {
      id: stampStreamId,
      bytes: encodePdfStreamObject(
        stampStreamId,
        "<< >>",
        encodeRawLatin1(buildVectorOps(options)),
      ),
    },
    {
      id: targetPage.objNum,
      bytes: encodeRawLatin1(`${targetPage.objNum} 0 obj\n${updatedPageDict}\nendobj\n`),
    },
  ];
  return appendIncrementalPdfUpdate(pdfBytes, newObjects, nextId, ctx, "stamp barcode");
}
