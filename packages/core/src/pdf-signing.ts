import { VellumError } from "./errors.js";
import { bytesToHex, concatBytes } from "./pdf-crypto.js";
import { decodePdfStringBytes, findBalancedDictRange } from "./pdf-dict-strip.js";
import {
  hasTrailerEncryptEntry,
  parseIndirectObjects,
  splitObjectStream,
} from "./pdf-object-parser.js";
import { decodeRawLatin1, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { sha256Bytes } from "./pdf-sha.js";
import { resolveOrderedPages } from "./searchable-pdf-writer.js";

const DEFAULT_PLACEHOLDER_BYTES = 4096;
const BYTE_RANGE_SLOT = "[0000000000 0000000000 0000000000 0000000000]";

export type ExternalPdfSigner = (
  digestSha256: Uint8Array,
  signedBytes: Uint8Array,
) => Promise<Uint8Array> | Uint8Array;

export interface PdfSignOptions {
  fieldName?: string;
  reason?: string;
  location?: string;
  signerName?: string;
  signingTime?: Date;
  pageIndex?: number;
  rect?: [number, number, number, number];
  placeholderBytes?: number;
  /** Callback (e.g., KMS/HSM/WebCrypto PKCS#7 builder) returning DER-encoded CMS signature bytes. */
  externalSigner: ExternalPdfSigner;
}

export interface PdfSignResult {
  bytes: Uint8Array;
  byteRange: [number, number, number, number];
  digestSha256Hex: string;
  signatureBytesLength: number;
  fieldName: string;
  sigObjectNumber: number;
  widgetObjectNumber: number;
}

function escapePdfString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/** Encodes ASCII as literal `(...)` and non-ASCII/Unicode (e.g. Korean) as UTF-16BE hex `<FEFF...>`. */
function encodePdfTextString(value: string): string {
  let isAscii = true;
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 0x7f) {
      isAscii = false;
      break;
    }
  }
  if (isAscii) return `(${escapePdfString(value)})`;
  let hex = "FEFF";
  for (let i = 0; i < value.length; i++) {
    hex += value.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

function formatPdfDate(date: Date): string {
  return `D:${date.toISOString().replace(/[-:T]/g, "").slice(0, 14)}Z`;
}

function findPrevStartXref(text: string): number | null {
  const matches = [...text.matchAll(/startxref\s+(\d+)/g)];
  const last = matches[matches.length - 1]?.[1];
  if (!last) return null;
  const parsed = Number.parseInt(last, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function findTargetPageObject(
  objects: ReturnType<typeof parseIndirectObjects>,
  rootObjNum: number,
  pageIndex: number,
): ReturnType<typeof parseIndirectObjects>[number] | null {
  const objMap = new Map<number, string>();
  for (const obj of objects) {
    const sp = splitObjectStream(obj.bodyBytes);
    objMap.set(
      obj.objectNumber,
      decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes),
    );
  }
  const ordered = resolveOrderedPages(rootObjNum, objMap);
  const chosen = ordered[pageIndex] ?? ordered[0];
  if (!chosen) return null;
  return objects.find((o) => o.objectNumber === chosen.objNum) ?? null;
}

function nextAvailableSignatureFieldName(objects: ReturnType<typeof parseIndirectObjects>): string {
  const used = new Set<string>();
  for (const obj of objects) {
    const sp = splitObjectStream(obj.bodyBytes);
    const body = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    for (const m of body.matchAll(/\/T\s*(\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]+>)/g)) {
      if (m[1]) used.add(decodePdfStringBytes(m[1]));
    }
  }
  let idx = 1;
  while (used.has(`Signature${idx}`)) idx += 1;
  return `Signature${idx}`;
}

function writeAsciiAt(target: Uint8Array, offset: number, text: string): void {
  target.set(encodeRawLatin1(text), offset);
}

function validateSignInput(pdfBytes: Uint8Array, options: PdfSignOptions): void {
  if (pdfBytes.length < 8 || decodeRawLatin1(pdfBytes.subarray(0, 5)) !== "%PDF-") {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      "Input bytes do not start with a valid %PDF- header.",
    );
  }
  if (typeof options?.externalSigner !== "function") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "An externalSigner callback is required to embed a cryptographic PKCS#7/CMS signature.",
    );
  }
  if (hasTrailerEncryptEntry(decodeTrailerTail(pdfBytes))) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "signPdfBytes cannot incrementally update an encrypted PDF; decrypt the document first.",
    );
  }
}

function buildSignatureDict(options: PdfSignOptions, placeholderHex: string): string {
  const sigMeta: string[] = [
    "/Type /Sig",
    "/Filter /Adobe.PPKLite",
    "/SubFilter /adbe.pkcs7.detached",
    `/ByteRange ${BYTE_RANGE_SLOT}`,
    `/Contents <${placeholderHex}>`,
    `/M (${formatPdfDate(options.signingTime ?? new Date())})`,
  ];
  if (options.signerName) sigMeta.push(`/Name ${encodePdfTextString(options.signerName)}`);
  if (options.reason) sigMeta.push(`/Reason ${encodePdfTextString(options.reason)}`);
  if (options.location) sigMeta.push(`/Location ${encodePdfTextString(options.location)}`);
  return `<< ${sigMeta.join(" ")} >>`;
}

function appendRefToArrayDict(dictText: string, key: string, ref: string): string {
  const closeIdx = dictText.lastIndexOf(">>");
  if (closeIdx < 0) return dictText;
  const arrayRe = new RegExp(`(${key}\\s*\\[)([^\\]]*)(\\])`);
  if (arrayRe.test(dictText)) {
    return dictText.replace(arrayRe, (_, open: string, inner: string, close: string) => {
      const trimmed = inner.trim();
      return `${open}${trimmed ? `${trimmed} ` : ""}${ref}${close}`;
    });
  }
  return `${dictText.slice(0, closeIdx).trimEnd()} ${key} [${ref}] ${dictText.slice(closeIdx)}`;
}

function updateCatalogWithAcroForm(
  catalogBody: string,
  widgetRef: string,
  objects: ReturnType<typeof parseIndirectObjects>,
  allocObj: () => number,
): { catalogBody: string; extraObj?: { num: number; body: string } } {
  const inlineRange = findBalancedDictRange(catalogBody, "/AcroForm");
  if (inlineRange) {
    const inner = catalogBody.slice(inlineRange.dictStart, inlineRange.dictEnd);
    let withField = appendRefToArrayDict(inner, "/Fields", widgetRef);
    if (!/\/SigFlags\b/.test(withField)) withField = withField.replace(/>>\s*$/, " /SigFlags 3 >>");
    const updated =
      catalogBody.slice(0, inlineRange.dictStart) +
      withField +
      catalogBody.slice(inlineRange.dictEnd);
    return { catalogBody: updated };
  }
  const refAcro = /\/AcroForm\s+(\d+)\s+\d+\s+R/.exec(catalogBody);
  if (refAcro?.[1]) {
    const acroNum = Number.parseInt(refAcro[1], 10);
    const existing = objects.find((o) => o.objectNumber === acroNum);
    if (existing) {
      let body = appendRefToArrayDict(decodeRawLatin1(existing.bodyBytes), "/Fields", widgetRef);
      if (!/\/SigFlags\b/.test(body)) body = body.replace(/>>\s*$/, " /SigFlags 3 >>");
      return { catalogBody, extraObj: { num: acroNum, body } };
    }
  }
  const acroObjNum = allocObj();
  const extraBody = `<< /Fields [${widgetRef}] /SigFlags 3 >>`;
  const closeIdx = catalogBody.lastIndexOf(">>");
  const nextCatalog =
    closeIdx >= 0
      ? `${catalogBody.slice(0, closeIdx).trimEnd()} /AcroForm ${acroObjNum} 0 R ${catalogBody.slice(closeIdx)}`
      : catalogBody;
  return { catalogBody: nextCatalog, extraObj: { num: acroObjNum, body: extraBody } };
}

function appendSignatureStructureObjects(
  objects: ReturnType<typeof parseIndirectObjects>,
  pageObj: ReturnType<typeof parseIndirectObjects>[number],
  catalogObj: ReturnType<typeof parseIndirectObjects>[number],
  rootObjNum: number,
  widgetRef: string,
  allocObj: () => number,
  pushObj: (num: number, raw: Uint8Array) => number,
): void {
  const pageText = decodeRawLatin1(pageObj.bodyBytes);
  const indirectAnnots = /\/Annots\s+(\d+)\s+\d+\s+R/.exec(pageText)?.[1];
  if (indirectAnnots) {
    const annotsNum = Number.parseInt(indirectAnnots, 10);
    const existingArr = objects.find((o) => o.objectNumber === annotsNum);
    const arrText = existingArr ? decodeRawLatin1(existingArr.bodyBytes) : "[]";
    const closePos = arrText.lastIndexOf("]");
    const updatedArr =
      closePos >= 0
        ? `${arrText.slice(0, closePos).trimEnd()} ${widgetRef} ${arrText.slice(closePos)}`
        : `[${widgetRef}]`;
    pushObj(annotsNum, encodeRawLatin1(`${annotsNum} 0 obj\n${updatedArr}\nendobj\n`));
  } else {
    const updatedPage = appendRefToArrayDict(pageText, "/Annots", widgetRef);
    pushObj(
      pageObj.objectNumber,
      encodeRawLatin1(`${pageObj.objectNumber} 0 obj\n${updatedPage}\nendobj\n`),
    );
  }
  const res = updateCatalogWithAcroForm(
    decodeRawLatin1(catalogObj.bodyBytes),
    widgetRef,
    objects,
    allocObj,
  );
  if (res.extraObj) {
    pushObj(
      res.extraObj.num,
      encodeRawLatin1(`${res.extraObj.num} 0 obj\n${res.extraObj.body}\nendobj\n`),
    );
  }
  pushObj(rootObjNum, encodeRawLatin1(`${rootObjNum} 0 obj\n${res.catalogBody}\nendobj\n`));
}

/**
 * Appends an incremental PDF signature update (`/Type /Sig`, `/Filter /Adobe.PPKLite`,
 * `/SubFilter /adbe.pkcs7.detached`) with UTF-16BE Unicode metadata, page `/Annots`
 * and catalog `/AcroForm` registration, exact byte-based `/ByteRange`/`startxref`,
 * and DER-encoded CMS/PKCS#7 bytes inside `/Contents <...>`.
 */
export async function signPdfBytes(
  pdfBytes: Uint8Array,
  options: PdfSignOptions,
): Promise<PdfSignResult> {
  validateSignInput(pdfBytes, options);
  const objects = parseIndirectObjects(pdfBytes);
  const trailerTail = decodeTrailerTail(pdfBytes);
  const rootMatch = /\/Root\s+(\d+\s+\d+\s+R)/.exec(trailerTail);
  if (objects.length === 0 || !rootMatch?.[1]) {
    throw new VellumError("UNSUPPORTED_FORMAT", "Cannot sign PDF without valid catalog root.");
  }

  const rootObjNum = Number.parseInt(rootMatch[1].split(/\s+/)[0] ?? "1", 10);
  const catalogObj = objects.find((o) => o.objectNumber === rootObjNum);
  const pageObj = findTargetPageObject(objects, rootObjNum, options.pageIndex ?? 0);
  if (!catalogObj || !pageObj) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot sign PDF: catalog or target page is not directly accessible (compressed /ObjStm).",
    );
  }
  let nextObjNum = objects.reduce((max, o) => Math.max(max, o.objectNumber), rootObjNum) + 1;
  const allocObj = () => nextObjNum++;
  const sigObjNum = allocObj();
  const widgetObjNum = allocObj();
  const widgetRef = `${widgetObjNum} 0 R`;
  const prevXref = findPrevStartXref(trailerTail);
  const fieldName = options.fieldName?.trim() || nextAvailableSignatureFieldName(objects);
  const placeholderBytes = Math.max(64, options.placeholderBytes ?? DEFAULT_PLACEHOLDER_BYTES);
  const placeholderHex = "0".repeat(placeholderBytes * 2);
  const rect = options.rect ?? [36, 36, 220, 96];

  const widgetParts = [
    "/Type /Annot",
    "/Subtype /Widget",
    "/FT /Sig",
    `/T ${encodePdfTextString(fieldName)}`,
    `/V ${sigObjNum} 0 R`,
    `/Rect [${rect.join(" ")}]`,
    "/F 132",
    `/P ${pageObj.objectNumber} 0 R`,
  ];

  const sigDictStr = buildSignatureDict(options, placeholderHex);
  const sigObjBytes = encodeRawLatin1(`${sigObjNum} 0 obj\n${sigDictStr}\nendobj\n`);
  const widgetObjBytes = encodeRawLatin1(
    `${widgetObjNum} 0 obj\n<< ${widgetParts.join(" ")} >>\nendobj\n`,
  );

  const chunks: Uint8Array[] = [pdfBytes];
  const entries: Array<{ num: number; offset: number }> = [];
  let cursor = pdfBytes.byteLength;
  if (pdfBytes.length > 0 && pdfBytes[pdfBytes.length - 1] !== 0x0a) {
    const nl = encodeRawLatin1("\n");
    chunks.push(nl);
    cursor += nl.byteLength;
  }
  const pushObj = (num: number, raw: Uint8Array) => {
    const offset = cursor;
    chunks.push(raw);
    cursor += raw.byteLength;
    entries.push({ num, offset });
    return offset;
  };

  const sigOffset = pushObj(sigObjNum, sigObjBytes);
  pushObj(widgetObjNum, widgetObjBytes);
  appendSignatureStructureObjects(
    objects,
    pageObj,
    catalogObj,
    rootObjNum,
    widgetRef,
    allocObj,
    pushObj,
  );

  const xrefOffset = cursor;
  const xrefLines = ["xref"];
  for (const e of entries) {
    xrefLines.push(`${e.num} 1`, `${String(e.offset).padStart(10, "0")} 00000 n `);
  }
  const prevPart = prevXref !== null ? `/Prev ${prevXref} ` : "";
  const idMatch = /\/ID\s*(\[[^\]]*\])/.exec(trailerTail);
  const idPart = idMatch?.[1] ? `/ID ${idMatch[1]} ` : "";
  xrefLines.push(
    "trailer",
    `<< /Size ${nextObjNum} /Root ${rootMatch[1]} ${prevPart}${idPart}>>`,
    "startxref",
    String(xrefOffset),
    "%%EOF\n",
  );
  chunks.push(encodeRawLatin1(xrefLines.join("\n")));

  const out = concatBytes(chunks);
  const sigHeaderLen = encodeRawLatin1(`${sigObjNum} 0 obj\n`).byteLength;
  const sigDictBytes = encodeRawLatin1(sigDictStr);
  const sigDictLatin1 = decodeRawLatin1(sigDictBytes);
  const contentsMarker = sigDictLatin1.indexOf(`/Contents <${placeholderHex}>`);
  const byteRangeMarker = sigDictLatin1.indexOf(`/ByteRange ${BYTE_RANGE_SLOT}`);
  const contentsOpenIdx = sigOffset + sigHeaderLen + contentsMarker + "/Contents ".length;
  const contentsCloseIdx = contentsOpenIdx + 1 + placeholderHex.length;
  const br: [number, number, number, number] = [
    0,
    contentsOpenIdx,
    contentsCloseIdx + 1,
    out.byteLength - (contentsCloseIdx + 1),
  ];
  writeAsciiAt(
    out,
    sigOffset + sigHeaderLen + byteRangeMarker + "/ByteRange ".length,
    `[${br.map((n) => String(n).padStart(10, "0")).join(" ")}]`,
  );

  const signedBytes = concatBytes([
    out.subarray(br[0], br[0] + br[1]),
    out.subarray(br[2], br[2] + br[3]),
  ]);
  const digest = sha256Bytes(signedBytes);
  const rawSig = await options.externalSigner(digest, signedBytes);
  if (!(rawSig instanceof Uint8Array) || rawSig.length === 0) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "externalSigner returned empty signature bytes.",
    );
  }
  if (rawSig.length > placeholderBytes) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Signature length (${rawSig.length}) exceeds placeholderBytes (${placeholderBytes}).`,
    );
  }
  writeAsciiAt(
    out,
    contentsOpenIdx + 1,
    bytesToHex(rawSig)
      .toUpperCase()
      .padEnd(placeholderBytes * 2, "0"),
  );
  return {
    bytes: out,
    byteRange: br,
    digestSha256Hex: bytesToHex(digest),
    signatureBytesLength: rawSig.length,
    fieldName,
    sigObjectNumber: sigObjNum,
    widgetObjectNumber: widgetObjNum,
  };
}
