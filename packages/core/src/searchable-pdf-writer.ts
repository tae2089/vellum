import { VellumError } from "./errors.js";
import type { OcrPageResult } from "./ocr.js";
import { concatBytes } from "./pdf-crypto.js";
import { parseIndirectObjects } from "./pdf-object-parser.js";
import { buildInvisibleOcrTextStream, type SearchablePdfOptions } from "./searchable-pdf.js";

const ASCII_ENCODER = new TextEncoder();

export function decodeLatin1Bytes(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return out;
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

function walkPageTree(
  objNum: number,
  objMap: ReadonlyMap<number, string>,
  out: number[],
  visited: Set<number>,
): void {
  if (visited.has(objNum)) return;
  visited.add(objNum);
  const body = objMap.get(objNum);
  if (!body) return;
  if (/\/Type\s*\/Pages\b/.test(body)) {
    const kids = /\/Kids\s*\[([\s\S]*?)\]/.exec(body)?.[1];
    if (!kids) return;
    for (const child of parseRefList(kids)) walkPageTree(child, objMap, out, visited);
    return;
  }
  if (/\/Type\s*\/Page\b(?!s)/.test(body)) out.push(objNum);
}

export function resolveOrderedPages(
  rootObjNum: number,
  objMap: ReadonlyMap<number, string>,
): Array<{ objNum: number; dictBody: string }> {
  const nums: number[] = [];
  const rootBody = objMap.get(rootObjNum) ?? "";
  const pagesRef = /\/Pages\s+(\d+)\s+\d+\s+R/.exec(rootBody)?.[1];
  if (pagesRef) walkPageTree(Number.parseInt(pagesRef, 10), objMap, nums, new Set());
  if (nums.length === 0) {
    for (const [objNum, body] of objMap) {
      if (/\/Type\s*\/Page\b(?!s)/.test(body)) nums.push(objNum);
    }
  }
  return nums
    .map((objNum) => ({ objNum, dictBody: (objMap.get(objNum) ?? "").trim() }))
    .filter((p) => p.dictBody.length > 0);
}

/** Builds a valid PDF `/ToUnicode` Identity-H CMap mapping 2-byte UTF-16BE codes to Unicode. */
export function buildIdentityToUnicodeCmap(): string {
  return [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<0000> <FFFF>",
    "endcodespacerange",
    "1 beginbfrange",
    "<0000> <FFFF> <0000>",
    "endbfrange",
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end",
  ].join("\n");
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
  objMap: ReadonlyMap<number, string>,
  pushObj: (objNum: number, body: string) => void,
): void {
  let updated = dictBody;
  if (/\/Contents\s*\[/.test(updated)) {
    updated = updated.replace(/\/Contents\s*\[([^\]]*)\]/, `/Contents [$1 ${ocrStreamObjNum} 0 R]`);
  } else if (/\/Contents\s+\d+\s+\d+\s+R/.test(updated)) {
    updated = updated.replace(
      /\/Contents\s+(\d+\s+\d+\s+R)/,
      `/Contents [$1 ${ocrStreamObjNum} 0 R]`,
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
  pageMetas: readonly { objNum: number; dictBody: string }[],
  pageSizes: readonly { width: number; height: number }[],
  options: SearchablePdfOptions,
  fontObjNum: number,
  objMap: ReadonlyMap<number, string>,
  allocObjNum: () => number,
  pushObj: (objNum: number, body: string) => void,
): number {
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
    const streamText = buildInvisibleOcrTextStream(ocrPage.words, size.width, size.height, options);
    if (!streamText) continue;
    const streamObjNum = allocObjNum();
    pushObj(streamObjNum, `<< /Length ${streamText.length} >>\nstream\n${streamText}\nendstream`);
    attachOcrOverlay(meta.objNum, meta.dictBody, streamObjNum, fontObjNum, objMap, pushObj);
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
): Uint8Array {
  const xrefLines = ["xref"];
  for (const entry of entries) {
    xrefLines.push(`${entry.objNum} 1`, `${String(entry.offset).padStart(10, "0")} 00000 n `);
  }
  xrefLines.push(
    "trailer",
    `<< /Size ${totalSize} /Root ${rootObjNum} 0 R /Prev ${prevXref} >>`,
    "startxref",
    String(xrefOffset),
    "%%EOF\n",
  );
  return ASCII_ENCODER.encode(xrefLines.join("\n"));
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
    chunks.push(ASCII_ENCODER.encode("\n"));
    cursor += 1;
  }
  const pushObj = (objNum: number, body: string): void => {
    const raw = ASCII_ENCODER.encode(`${objNum} 0 obj\n${body}\nendobj\n`);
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

  chunks.push(buildIncrementalTrailer(entries, nextObjNum, rootObjNum, prevXref, cursor));
  return concatBytes(chunks);
}
