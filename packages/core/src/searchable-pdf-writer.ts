import { VellumError } from "./errors.js";
import type { OcrPageResult } from "./ocr.js";
import { concatBytes } from "./pdf-crypto.js";
import { hasTrailerEncryptEntry, parseIndirectObjects } from "./pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import {
  buildIdentityToUnicodeCmap,
  buildInvisibleOcrTextStream,
  type OcrPageGeometry,
  type SearchablePdfOptions,
} from "./searchable-pdf.js";

export { buildIdentityToUnicodeCmap };

export function decodeLatin1Bytes(bytes: Uint8Array): string {
  return decodeRawLatin1(bytes);
}

function parseLatestObjectMap(pdfBytes: Uint8Array): Map<number, string> {
  const map = new Map<number, string>();
  for (const obj of parseIndirectObjects(pdfBytes)) {
    map.set(obj.objectNumber, decodeLatin1Bytes(obj.bodyBytes));
  }
  return map;
}

function parseRefList(raw: string): number[] {
  return [...raw.matchAll(/(\d+)\s+\d+\s+R/g)]
    .map((m) => Number.parseInt(m[1] ?? "0", 10))
    .filter((n) => n > 0);
}

function parsePdfBox(
  body: string,
  key: "MediaBox" | "CropBox",
): [number, number, number, number] | undefined {
  const m = new RegExp(`\\/${key}\\s*\\[\\s*([^\\]]+)\\]`).exec(body);
  const nums = m?.[1]?.trim().split(/\s+/).map(Number) ?? [];
  if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n))) return undefined;
  return [
    Math.min(nums[0], nums[2]),
    Math.min(nums[1], nums[3]),
    Math.max(nums[0], nums[2]),
    Math.max(nums[1], nums[3]),
  ];
}

function parsePdfRotate(body: string): (0 | 90 | 180 | 270) | undefined {
  const m = /\/Rotate\s+(-?\d+)/.exec(body);
  if (!m?.[1]) return undefined;
  const norm = ((Number.parseInt(m[1], 10) % 360) + 360) % 360;
  return norm === 90 || norm === 180 || norm === 270 ? norm : 0;
}

interface InheritedPageGeom {
  mediaBox?: [number, number, number, number];
  cropBox?: [number, number, number, number];
  rotation?: 0 | 90 | 180 | 270;
}

interface OrderedPageMeta {
  objNum: number;
  dictBody: string;
  geometry?: OcrPageGeometry;
}

function walkPageTree(
  objNum: number,
  objMap: ReadonlyMap<number, string>,
  out: OrderedPageMeta[],
  visited: Set<number>,
  inherited: InheritedPageGeom,
): void {
  if (visited.has(objNum)) return;
  visited.add(objNum);
  const body = objMap.get(objNum);
  if (!body) return;
  const next: InheritedPageGeom = {
    mediaBox: parsePdfBox(body, "MediaBox") ?? inherited.mediaBox,
    cropBox: parsePdfBox(body, "CropBox") ?? inherited.cropBox,
    rotation: parsePdfRotate(body) ?? inherited.rotation,
  };
  if (/\/Type\s*\/Pages\b/.test(body)) {
    const kids = /\/Kids\s*\[([\s\S]*?)\]/.exec(body)?.[1];
    if (!kids) return;
    for (const child of parseRefList(kids)) walkPageTree(child, objMap, out, visited, next);
    return;
  }
  if (/\/Type\s*\/Page\b(?!s)/.test(body)) {
    const crop = next.cropBox ?? next.mediaBox;
    const geometry: OcrPageGeometry | undefined = crop
      ? { cropBox: crop, rotation: next.rotation ?? 0 }
      : undefined;
    out.push({ objNum, dictBody: body.trim(), geometry });
  }
}

export function resolveOrderedPages(
  rootObjNum: number,
  objMap: ReadonlyMap<number, string>,
): OrderedPageMeta[] {
  const pages: OrderedPageMeta[] = [];
  const rootBody = objMap.get(rootObjNum) ?? "";
  const pagesRef = /\/Pages\s+(\d+)\s+\d+\s+R/.exec(rootBody)?.[1];
  if (pagesRef) walkPageTree(Number.parseInt(pagesRef, 10), objMap, pages, new Set(), {});
  if (pages.length === 0) {
    for (const [objNum, body] of objMap) {
      if (/\/Type\s*\/Page\b(?!s)/.test(body)) {
        const crop = parsePdfBox(body, "CropBox") ?? parsePdfBox(body, "MediaBox");
        pages.push({
          objNum,
          dictBody: body.trim(),
          geometry: crop ? { cropBox: crop, rotation: parsePdfRotate(body) ?? 0 } : undefined,
        });
      }
    }
  }
  return pages.filter((p) => p.dictBody.length > 0);
}

function attachFontInsideResources(
  resBody: string,
  fontObjNum: number,
  objMap: ReadonlyMap<number, string>,
  pushObj: (objNum: number, body: string) => void,
  resObjNum: number | null,
): string | null {
  const indirectFont = /\/Font\s+(\d+)\s+\d+\s+R/.exec(resBody)?.[1];
  if (indirectFont) {
    const fNum = Number.parseInt(indirectFont, 10);
    const fBody = objMap.get(fNum) ?? "<< >>";
    pushObj(fNum, fBody.replace(/<<\s*/, `<< /F_OCR ${fontObjNum} 0 R `));
    return null;
  }
  let updated = resBody;
  if (/\/Font\s*<</.test(updated)) {
    updated = updated.replace(/\/Font\s*<</, `/Font << /F_OCR ${fontObjNum} 0 R `);
  } else {
    const closeIdx = updated.lastIndexOf(">>");
    updated =
      closeIdx === -1
        ? `<< ${updated} /Font << /F_OCR ${fontObjNum} 0 R >> >>`
        : `${updated.slice(0, closeIdx)} /Font << /F_OCR ${fontObjNum} 0 R >> ${updated.slice(closeIdx)}`;
  }
  if (resObjNum !== null) {
    pushObj(resObjNum, updated);
    return null;
  }
  return updated;
}

function attachOcrFontToPage(
  updatedPageDict: string,
  fontObjNum: number,
  objMap: ReadonlyMap<number, string>,
  pushObj: (objNum: number, body: string) => void,
): string {
  const indirectRes = /\/Resources\s+(\d+)\s+\d+\s+R/.exec(updatedPageDict)?.[1];
  if (indirectRes) {
    const rNum = Number.parseInt(indirectRes, 10);
    const rBody = objMap.get(rNum);
    if (rBody) {
      attachFontInsideResources(rBody, fontObjNum, objMap, pushObj, rNum);
      return updatedPageDict;
    }
  }
  if (/\/Resources\s*<</.test(updatedPageDict)) {
    const indirectFont = /\/Resources\s*<<[\s\S]*?\/Font\s+(\d+)\s+\d+\s+R/.exec(
      updatedPageDict,
    )?.[1];
    if (indirectFont) {
      const fNum = Number.parseInt(indirectFont, 10);
      const fBody = objMap.get(fNum) ?? "<< >>";
      pushObj(fNum, fBody.replace(/<<\s*/, `<< /F_OCR ${fontObjNum} 0 R `));
      return updatedPageDict;
    }
    if (/\/Resources\s*<<[\s\S]*?\/Font\s*<</.test(updatedPageDict)) {
      return updatedPageDict.replace(
        /(\/Resources\s*<<[\s\S]*?\/Font\s*<<)/,
        `$1 /F_OCR ${fontObjNum} 0 R `,
      );
    }
    return updatedPageDict.replace(
      /(\/Resources\s*<<)/,
      `$1 /Font << /F_OCR ${fontObjNum} 0 R >> `,
    );
  }
  const closeIdx = updatedPageDict.lastIndexOf(">>");
  const resSnippet = `/Resources << /Font << /F_OCR ${fontObjNum} 0 R >> >>`;
  return closeIdx === -1
    ? `<< ${updatedPageDict} ${resSnippet} >>`
    : `${updatedPageDict.slice(0, closeIdx)} ${resSnippet} ${updatedPageDict.slice(closeIdx)}`;
}

function attachOcrOverlay(
  pageObjNum: number,
  dictBody: string,
  ocrStreamObjNum: number,
  fontObjNum: number,
  qObjNum: number,
  endQObjNum: number,
  objMap: ReadonlyMap<number, string>,
  pushObj: (objNum: number, body: string) => void,
): void {
  let updated = dictBody;
  // Wrap existing content streams in `q` / `Q` so prior CTM changes never skew OCR text (#536).
  if (/\/Contents\s*\[/.test(updated)) {
    updated = updated.replace(
      /\/Contents\s*\[([^\]]*)\]/,
      `/Contents [${qObjNum} 0 R $1 ${endQObjNum} 0 R ${ocrStreamObjNum} 0 R]`,
    );
  } else if (/\/Contents\s+\d+\s+\d+\s+R/.test(updated)) {
    updated = updated.replace(
      /\/Contents\s+(\d+\s+\d+\s+R)/,
      `/Contents [${qObjNum} 0 R $1 ${endQObjNum} 0 R ${ocrStreamObjNum} 0 R]`,
    );
  } else {
    const closeIdx = updated.lastIndexOf(">>");
    updated =
      closeIdx === -1
        ? `<< ${updated} /Contents ${ocrStreamObjNum} 0 R >>`
        : `${updated.slice(0, closeIdx)} /Contents ${ocrStreamObjNum} 0 R ${updated.slice(closeIdx)}`;
  }
  pushObj(pageObjNum, attachOcrFontToPage(updated, fontObjNum, objMap, pushObj));
}

function writeOcrType0Font(
  allocObjNum: () => number,
  pushObj: (objNum: number, body: string) => void,
): number {
  const cmap = buildIdentityToUnicodeCmap();
  const cmapObjNum = allocObjNum();
  pushObj(cmapObjNum, `<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`);
  const cidFontObjNum = allocObjNum();
  pushObj(
    cidFontObjNum,
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Helvetica /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /W [0 [500]] >>",
  );
  const fontObjNum = allocObjNum();
  pushObj(
    fontObjNum,
    `<< /Type /Font /Subtype /Type0 /BaseFont /Helvetica /Encoding /Identity-H /DescendantFonts [${cidFontObjNum} 0 R] /ToUnicode ${cmapObjNum} 0 R >>`,
  );
  return fontObjNum;
}

function appendOcrPages(
  nonEmptyPages: readonly OcrPageResult[],
  pageMetas: readonly OrderedPageMeta[],
  pageSizes: readonly { width: number; height: number }[],
  options: SearchablePdfOptions,
  fontObjNum: number,
  objMap: ReadonlyMap<number, string>,
  allocObjNum: () => number,
  pushObj: (objNum: number, body: string) => void,
): number {
  const qObjNum = allocObjNum();
  pushObj(qObjNum, "<< /Length 2 >>\nstream\nq\n\nendstream");
  const endQObjNum = allocObjNum();
  pushObj(endQObjNum, "<< /Length 3 >>\nstream\n\nQ\n\nendstream");
  let attached = 0;
  for (const ocrPage of nonEmptyPages) {
    const meta = pageMetas[ocrPage.pageIndex];
    if (!meta) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Cannot locate page ${ocrPage.pageIndex + 1} to attach OCR text layer.`,
      );
    }
    const size = pageSizes[ocrPage.pageIndex] ?? { width: 612, height: 792 };
    const streamText = buildInvisibleOcrTextStream(
      ocrPage.words,
      size.width,
      size.height,
      options,
      meta.geometry,
    );
    if (!streamText) continue;
    const streamObjNum = allocObjNum();
    pushObj(streamObjNum, `<< /Length ${streamText.length} >>\nstream\n${streamText}\nendstream`);
    attachOcrOverlay(
      meta.objNum,
      meta.dictBody,
      streamObjNum,
      fontObjNum,
      qObjNum,
      endQObjNum,
      objMap,
      pushObj,
    );
    attached += 1;
  }
  return attached;
}

function hasUsableOcrWords(page: OcrPageResult, minConfidence: number): boolean {
  return page.words.some(
    (w) => w.text.trim() && (w.confidence === undefined || w.confidence >= minConfidence),
  );
}

function buildIncrementalTrailer(
  entries: readonly { objNum: number; offset: number }[],
  totalSize: number,
  rootObjNum: number,
  prevXref: number,
  xrefOffset: number,
  idEntry?: string | null,
): Uint8Array {
  const xrefLines = ["xref"];
  for (const entry of entries) {
    xrefLines.push(`${entry.objNum} 1`, `${String(entry.offset).padStart(10, "0")} 00000 n `);
  }
  const idPart = idEntry ? ` /ID ${idEntry}` : "";
  xrefLines.push(
    "trailer",
    `<< /Size ${totalSize} /Root ${rootObjNum} 0 R /Prev ${prevXref}${idPart} >>`,
    "startxref",
    String(xrefOffset),
    "%%EOF\n",
  );
  return encodeRawLatin1(xrefLines.join("\n"));
}

/**
 * Burns invisible Unicode-searchable OCR text (`3 Tr`, Type0 Identity-H + `/ToUnicode`)
 * in true page-tree order while preserving indirect `/Resources` and rejecting unresolvable ObjStm pages (#399).
 */
export function writeSearchablePdfIncremental(
  pdfBytes: Uint8Array,
  ocrPages: readonly OcrPageResult[],
  pageSizes: readonly { width: number; height: number }[],
  options: SearchablePdfOptions = {},
): Uint8Array {
  if (ocrPages.length === 0) return pdfBytes;
  const minConfidence = options.minConfidence ?? 0.2;
  const nonEmptyPages = ocrPages.filter((p) => hasUsableOcrWords(p, minConfidence));
  if (nonEmptyPages.length === 0) return pdfBytes;

  const latin1 = decodeLatin1Bytes(pdfBytes);
  if (hasTrailerEncryptEntry(latin1)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "exportSearchablePdf cannot incrementally update an encrypted PDF; decrypt the document first.",
    );
  }
  const idEntry = [...latin1.matchAll(/\/ID\s*(\[[^\]]*\])/g)].at(-1)?.[1] ?? null;
  const rootObjNum = Number.parseInt(/\/Root\s+(\d+)\s+\d+\s+R/.exec(latin1)?.[1] ?? "1", 10) || 1;
  const prevXref =
    Number.parseInt([...latin1.matchAll(/startxref\s+(\d+)/g)].at(-1)?.[1] ?? "0", 10) || 0;
  const objMap = parseLatestObjectMap(pdfBytes);
  const pageMetas = resolveOrderedPages(rootObjNum, objMap);
  if (pageMetas.length === 0 && /\/ObjStm\b/.test(latin1)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot burn OCR text into compressed object-stream (/ObjStm) PDF.",
    );
  }

  let nextObjNum = Math.max(rootObjNum, ...objMap.keys()) + 1;
  const allocObjNum = () => nextObjNum++;
  const chunks: Uint8Array[] = [pdfBytes];
  let cursor = pdfBytes.byteLength;
  const entries: Array<{ objNum: number; offset: number }> = [];
  if (pdfBytes.length > 0 && pdfBytes[pdfBytes.length - 1] !== 0x0a) {
    chunks.push(encodeRawLatin1("\n"));
    cursor += 1;
  }
  const pushObj = (objNum: number, body: string): void => {
    const raw = encodeRawLatin1(`${objNum} 0 obj\n${body}\nendobj\n`);
    entries.push({ objNum, offset: cursor });
    chunks.push(raw);
    cursor += raw.byteLength;
  };

  const fontObjNum = writeOcrType0Font(allocObjNum, pushObj);
  const attached = appendOcrPages(
    nonEmptyPages,
    pageMetas,
    pageSizes,
    options,
    fontObjNum,
    objMap,
    allocObjNum,
    pushObj,
  );
  if (attached === 0) return pdfBytes;

  chunks.push(buildIncrementalTrailer(entries, nextObjNum, rootObjNum, prevXref, cursor, idEntry));
  return concatBytes(chunks);
}
