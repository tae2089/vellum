import { encodeQrCode, type QrCodeResult } from "./barcode-qr-matrix.js";
import { concatBytes } from "./pdf-crypto.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { parseIndirectObjects, splitObjectStream } from "./pdf-object-parser.js";
import { decodeRawLatin1, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";

export { encodeQrCode, type QrCodeResult };

const PDF_HEADER = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");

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

function appendCode128Ops(ops: string[], opts: BarcodeStampOptions): void {
  const code = encodeCode128B(opts.payload);
  const mw = opts.width / code.widthModules;
  let i = 0;
  while (i < code.modules.length) {
    if (code.modules[i] === 1) {
      const s = i;
      while (i < code.modules.length && code.modules[i] === 1) i += 1;
      ops.push(
        `${(opts.x + s * mw).toFixed(2)} ${opts.y.toFixed(2)} ${((i - s) * mw).toFixed(2)} ${opts.height.toFixed(2)} re f`,
      );
    } else {
      i += 1;
    }
  }
}

function appendQrOps(ops: string[], opts: BarcodeStampOptions): void {
  const qr = encodeQrCode(opts.payload);
  const quiet = 2;
  const total = qr.size + quiet * 2;
  const cellW = opts.width / total;
  const cellH = opts.height / total;
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.matrix[r]?.[c]) {
        const rx = opts.x + (c + quiet) * cellW;
        const ry = opts.y + (total - 1 - (r + quiet)) * cellH;
        ops.push(`${rx.toFixed(2)} ${ry.toFixed(2)} ${cellW.toFixed(2)} ${cellH.toFixed(2)} re f`);
      }
    }
  }
}

function buildVectorOps(opts: BarcodeStampOptions): string {
  const ops: string[] = [
    "q",
    "1 g",
    `${opts.x} ${opts.y} ${opts.width} ${opts.height} re f`,
    "0 g",
  ];
  if (opts.kind === "code128") appendCode128Ops(ops, opts);
  else appendQrOps(ops, opts);
  ops.push("Q");
  return ops.join("\n");
}

function appendContentRef(dict: string, streamId: number): string {
  const arr = /\/Contents\s*\[([^\]]*)\]/.exec(dict);
  if (arr?.[1]) return dict.replace(arr[0], `/Contents [${arr[1]} ${streamId} 0 R]`);
  const single = /\/Contents\s+(\d+\s+\d+\s+R)/.exec(dict);
  if (single?.[1]) return dict.replace(single[0], `/Contents [${single[1]} ${streamId} 0 R]`);
  return dict.replace(/>>\s*$/, ` /Contents [${streamId} 0 R] >>`);
}

function appendObjBytes(
  chunks: Uint8Array[],
  id: number,
  gen: number,
  dict: string,
  stream: Uint8Array | null,
): number {
  const d = stream
    ? stripBalancedPdfDictEntry(dict, "/Length").text.replace(
        />>\s*$/,
        ` /Length ${stream.byteLength} >>`,
      )
    : dict;
  const head = encodeRawLatin1(`${id} ${gen} obj\n${d}`);
  chunks.push(head);
  if (!stream) {
    const end = encodeRawLatin1("\nendobj\n");
    chunks.push(end);
    return head.byteLength + end.byteLength;
  }
  const a = encodeRawLatin1("\nstream\n");
  const b = encodeRawLatin1("\nendstream\nendobj\n");
  chunks.push(a, stream, b);
  return head.byteLength + a.byteLength + stream.byteLength + b.byteLength;
}

/**
 * Stamps a crisp vector Code 128B barcode or QR Code onto `options.pageIndex`
 * by appending a vector graphics content stream (`re f`) cleanly readable by PDFium.
 */
export function stampBarcodeOnPdf(pdfBytes: Uint8Array, options: BarcodeStampOptions): Uint8Array {
  const objects = parseIndirectObjects(pdfBytes);
  const tail = decodeTrailerTail(pdfBytes);
  const rootObjNum = Number.parseInt(/\/Root\s+(\d+)\s+\d+\s+R/.exec(tail)?.[1] ?? "1", 10);
  const pageNums = objects
    .filter((o) => /\/Type\s*\/Page\b(?!s)/.test(decodeRawLatin1(o.bodyBytes)))
    .map((o) => o.objectNumber);
  const targetPageObj = pageNums[options.pageIndex];
  if (targetPageObj === undefined) throw new Error(`Page index ${options.pageIndex} not found.`);

  const stampStreamId = objects.reduce((m, o) => Math.max(m, o.objectNumber), rootObjNum) + 1;
  const chunks: Uint8Array[] = [PDF_HEADER];
  const offsets = new Map<number, number>();
  let cursor = PDF_HEADER.byteLength;

  for (const obj of objects) {
    offsets.set(obj.objectNumber, cursor);
    const sp = splitObjectStream(obj.bodyBytes);
    const rawDict = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    const nextDict =
      obj.objectNumber === targetPageObj ? appendContentRef(rawDict, stampStreamId) : rawDict;
    const stream = sp ? obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd) : null;
    cursor += appendObjBytes(chunks, obj.objectNumber, obj.generationNumber, nextDict, stream);
  }
  offsets.set(stampStreamId, cursor);
  cursor += appendObjBytes(
    chunks,
    stampStreamId,
    0,
    "<< >>",
    encodeRawLatin1(buildVectorOps(options)),
  );

  const size = stampStreamId + 1;
  const lines = [`xref\n0 ${size}\n0000000000 65535 f \n`];
  for (let i = 1; i < size; i++) {
    const off = offsets.get(i);
    lines.push(
      off === undefined ? "0000000000 65535 f \n" : `${String(off).padStart(10, "0")} 00000 n \n`,
    );
  }
  lines.push(`trailer\n<< /Size ${size} /Root ${rootObjNum} 0 R >>\nstartxref\n${cursor}\n%%EOF\n`);
  chunks.push(encodeRawLatin1(lines.join("")));
  return concatBytes(chunks);
}
