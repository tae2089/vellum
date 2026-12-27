import { VellumError } from "./errors.js";
import type { OcrPageResult } from "./ocr.js";
import {
  buildClassicTrailer,
  conversionMetadata,
  readPdfForRewrite,
  xrefReference,
} from "./pdf-classic-xref.js";
import { concatBytes } from "./pdf-crypto.js";
import {
  assertPdfUnencrypted,
  hasPdfByteToken,
  type ParsedIndirectObject,
  parseIndirectObjects,
  splitObjectStream,
} from "./pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { pdfReferenceNumbers } from "./pdf-reference-scan.js";
import { PdfTraversal, resolveKidsArrayBody, resolvePagesRoot } from "./pdf-traversal.js";
import {
  buildIdentityToUnicodeCmap,
  buildInvisibleOcrTextStream,
  type OcrPageGeometry,
  type SearchablePdfOptions,
} from "./searchable-pdf.js";
import {
  appendTopLevelDictValue,
  assertPreservedCatalogFeatures,
  attachOcrFontPreservingResources,
  buildWrappedContentsValue,
  getTopLevelDictValue,
  type ResourceMergeState,
  setTopLevelDictValue,
} from "./searchable-pdf-dict.js";

export { buildIdentityToUnicodeCmap };

const PDF_HEADER_17 = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");

export function decodeLatin1Bytes(bytes: Uint8Array): string {
  return decodeRawLatin1(bytes);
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

interface InheritedPageAttrs {
  mediaBox?: [number, number, number, number];
  cropBox?: [number, number, number, number];
  rotation?: 0 | 90 | 180 | 270;
  resources?: string;
}

interface OrderedPageMeta {
  objNum: number;
  dictBody: string;
  geometry?: OcrPageGeometry;
  inheritedResources?: string;
}

function walkPageTree(
  objNum: number,
  objMap: ReadonlyMap<number, string>,
  out: OrderedPageMeta[],
  visited: PdfTraversal,
  depth: number,
  inherited: InheritedPageAttrs,
): void {
  if (!visited.enter(objNum, depth)) return;
  const body = objMap.get(objNum);
  if (!body) return;
  const next: InheritedPageAttrs = {
    mediaBox: parsePdfBox(body, "MediaBox") ?? inherited.mediaBox,
    cropBox: parsePdfBox(body, "CropBox") ?? inherited.cropBox,
    rotation: parsePdfRotate(body) ?? inherited.rotation,
    resources: getTopLevelDictValue(body, "/Resources") ?? inherited.resources,
  };
  if (/\/Type\s*\/Pages\b/.test(body)) {
    const kids = resolveKidsArrayBody(body, objMap);
    if (!kids) return;
    for (const child of pdfReferenceNumbers(kids)) {
      walkPageTree(child, objMap, out, visited, depth + 1, next);
    }
    return;
  }
  if (/\/Type\s*\/Page\b(?!s)/.test(body)) {
    const crop = next.cropBox ?? next.mediaBox;
    const geometry: OcrPageGeometry | undefined = crop
      ? { cropBox: crop, rotation: next.rotation ?? 0 }
      : undefined;
    out.push({ objNum, dictBody: body.trim(), geometry, inheritedResources: next.resources });
  }
}

export function resolveOrderedPages(
  rootObjNum: number,
  objMap: ReadonlyMap<number, string>,
): OrderedPageMeta[] {
  const pages: OrderedPageMeta[] = [];
  const rootBody = objMap.get(rootObjNum) ?? "";
  const pagesRef = resolvePagesRoot(rootBody);
  if (pagesRef) walkPageTree(pagesRef, objMap, pages, new PdfTraversal(), 1, {});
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

function attachOcrOverlay(
  meta: OrderedPageMeta,
  ocrStreamObjNum: number,
  fontObjNum: number,
  qObjNum: number,
  endQObjNum: number,
  resState: ResourceMergeState,
): void {
  const contentsVal = getTopLevelDictValue(meta.dictBody, "/Contents");
  const wrappedContents = buildWrappedContentsValue(
    contentsVal,
    ocrStreamObjNum,
    qObjNum,
    endQObjNum,
    resState.objMap,
  );
  const withContents = contentsVal
    ? setTopLevelDictValue(meta.dictBody, "/Contents", wrappedContents)
    : appendTopLevelDictValue(meta.dictBody, "/Contents", wrappedContents);
  const withFont = attachOcrFontPreservingResources(
    withContents,
    meta.inheritedResources,
    fontObjNum,
    resState,
  );
  resState.pushObj(meta.objNum, withFont);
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
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Helvetica /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 >>",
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
  resState: ResourceMergeState,
): number {
  const qObjNum = resState.allocObjNum();
  resState.pushObj(qObjNum, "<< /Length 2 >>\nstream\nq\n\nendstream");
  const endQObjNum = resState.allocObjNum();
  resState.pushObj(endQObjNum, "<< /Length 3 >>\nstream\n\nQ\n\nendstream");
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
    const streamObjNum = resState.allocObjNum();
    resState.pushObj(
      streamObjNum,
      `<< /Length ${streamText.length} >>\nstream\n${streamText}\nendstream`,
    );
    attachOcrOverlay(meta, streamObjNum, fontObjNum, qObjNum, endQObjNum, resState);
    attached += 1;
  }
  return attached;
}

function hasUsableOcrWords(page: OcrPageResult, minConfidence: number): boolean {
  return page.words.some(
    (w) =>
      w.text.trim() &&
      (w.confidence === undefined ||
        (Number.isFinite(w.confidence) && w.confidence >= minConfidence)),
  );
}

function serializeFullRewrite(
  objects: readonly ParsedIndirectObject[],
  patches: ReadonlyMap<number, string>,
  generations: ReadonlyMap<number, number>,
  rootObjNum: number,
  size: number,
  metadata: ReturnType<typeof conversionMetadata>,
): Uint8Array {
  const chunks: Uint8Array[] = [PDF_HEADER_17];
  const offsets = new Map<number, number>();
  let cursor = PDF_HEADER_17.byteLength;
  const emitted = new Set<number>();

  const emitRaw = (objNum: number, gen: number, bodyBytes: Uint8Array): void => {
    const head = encodeRawLatin1(`${objNum} ${gen} obj\n`);
    const tail = encodeRawLatin1("\nendobj\n");
    offsets.set(objNum, cursor);
    chunks.push(head, bodyBytes, tail);
    cursor += head.byteLength + bodyBytes.byteLength + tail.byteLength;
    emitted.add(objNum);
  };

  for (const obj of objects) {
    const patch = patches.get(obj.objectNumber);
    const body = patch !== undefined ? encodeRawLatin1(patch) : obj.bodyBytes;
    emitRaw(obj.objectNumber, obj.generationNumber, body);
  }
  for (const [objNum, body] of patches) {
    if (emitted.has(objNum)) continue;
    emitRaw(objNum, generations.get(objNum) ?? 0, encodeRawLatin1(body));
  }

  const originalCatalog = objects.find((o) => o.objectNumber === rootObjNum);
  const origCatalogText = originalCatalog
    ? decodeLatin1Bytes(originalCatalog.bodyBytes)
    : undefined;
  const writtenCatalogText = patches.get(rootObjNum) ?? origCatalogText;
  assertPreservedCatalogFeatures(origCatalogText, writtenCatalogText, emitted);

  chunks.push(
    buildClassicTrailer(offsets, generations, cursor, {
      size,
      rootRef: xrefReference(rootObjNum, generations),
      ...metadata,
    }),
  );
  return concatBytes(chunks);
}

function serializeIncrementalUpdate(
  pdfBytes: Uint8Array,
  patches: ReadonlyMap<number, string>,
  generations: ReadonlyMap<number, number>,
  trailer: { size: number; rootRef: string; prevXref?: number; infoRef?: string; idArray?: string },
): Uint8Array {
  const chunks: Uint8Array[] = [pdfBytes];
  let cursor = pdfBytes.byteLength;
  const offsets = new Map<number, number>();
  if (pdfBytes.length > 0 && pdfBytes[pdfBytes.length - 1] !== 0x0a) {
    chunks.push(encodeRawLatin1("\n"));
    cursor += 1;
  }
  for (const [objNum, body] of patches) {
    const raw = encodeRawLatin1(`${objNum} ${generations.get(objNum) ?? 0} obj\n${body}\nendobj\n`);
    offsets.set(objNum, cursor);
    chunks.push(raw);
    cursor += raw.byteLength;
  }
  chunks.push(buildClassicTrailer(offsets, generations, cursor, trailer));
  return concatBytes(chunks);
}

function hasCompressedObjectStream(pdfBytes: Uint8Array): boolean {
  if (!hasPdfByteToken(pdfBytes, "/ObjStm")) return false;
  for (const obj of parseIndirectObjects(pdfBytes)) {
    const sp = splitObjectStream(obj.bodyBytes);
    if (!sp) continue;
    if (/\/Type\s*\/ObjStm\b/.test(decodeLatin1Bytes(obj.bodyBytes.subarray(0, sp.dictEnd)))) {
      return true;
    }
  }
  return false;
}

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

  assertPdfUnencrypted(pdfBytes, "export searchable PDF");
  const { objects, fields, prevXref, compressed } = readPdfForRewrite(pdfBytes);
  if (fields.has("Encrypt")) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Cannot edit an encrypted PDF.");
  }

  const generations = new Map<number, number>();
  let size = Number(fields.get("Size")) || 1;
  for (const obj of objects) {
    generations.set(obj.objectNumber, obj.generationNumber);
    size = Math.max(size, obj.objectNumber + 1);
  }
  const rootObjNum = Number.parseInt(fields.get("Root") ?? "1", 10);
  const objMap = new Map(
    objects.map((obj) => [obj.objectNumber, decodeLatin1Bytes(obj.bodyBytes)]),
  );
  const pageMetas = resolveOrderedPages(rootObjNum, objMap);
  if (pageMetas.length === 0) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Cannot locate pages to attach OCR text layer.");
  }

  let nextObjNum = size;
  const allocObjNum = () => nextObjNum++;
  const patches = new Map<number, string>();
  const pushObj = (objNum: number, body: string): void => {
    patches.set(objNum, body);
  };
  const resState: ResourceMergeState = {
    objMap,
    allocObjNum,
    pushObj,
    patchedResObjs: new Set(),
    patchedFontObjs: new Set(),
  };

  const fontObjNum = writeOcrType0Font(allocObjNum, pushObj);
  const attached = appendOcrPages(
    nonEmptyPages,
    pageMetas,
    pageSizes,
    options,
    fontObjNum,
    resState,
  );
  if (attached === 0) return pdfBytes;

  const metadata = conversionMetadata(fields, objects);
  // Compressed /ObjStm PDFs cannot safely receive a classic /Prev trailer;
  // rewrite unpacked objects into a classic xref so AcroForm and Outlines survive (#1420).
  // Standalone /XRef streams without /ObjStm remain incremental (#1443).
  if (compressed && hasCompressedObjectStream(pdfBytes)) {
    return serializeFullRewrite(objects, patches, generations, rootObjNum, nextObjNum, metadata);
  }
  return serializeIncrementalUpdate(pdfBytes, patches, generations, {
    size: nextObjNum,
    rootRef: xrefReference(rootObjNum, generations),
    prevXref,
    ...metadata,
  });
}
