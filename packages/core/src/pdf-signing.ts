import { VellumError } from "./errors.js";
import { buildClassicTrailer } from "./pdf-classic-xref.js";
import { bytesToHex, concatBytes } from "./pdf-crypto.js";
import { decodePdfStringBytes } from "./pdf-dict-strip.js";
import { editDictionary, updateDictionary } from "./pdf-edit-array.js";
import {
  appendUniquePdfRefs,
  pickUniqueFieldName,
  resolveCatalogAcroFormDict,
} from "./pdf-form-fields-array.js";
import {
  hasTrailerEncryptEntry,
  type parseIndirectObjects,
  splitObjectStream,
} from "./pdf-object-parser.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { decodeRawLatin1, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { sha256Bytes } from "./pdf-sha.js";
import {
  DEFAULT_SIGNER_TIMEOUT_MS,
  runWithAbortAndTimeout,
  validateDerSignatureBytes,
} from "./pdf-signing-guards.js";
import { assertDocumentStatePreserved, capturePdfDocumentState } from "./pdf-signing-integrity.js";

const DEFAULT_PLACEHOLDER_BYTES = 4096;
const BYTE_RANGE_SLOT = "[0000000000 0000000000 0000000000 0000000000]";

export interface ExternalSignerContext {
  signal?: AbortSignal;
}

export type ExternalPdfSigner = (
  digestSha256: Uint8Array,
  signedBytes: Uint8Array,
  context?: ExternalSignerContext,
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
  /** Optional timeout (ms) for externalSigner before failing (default: 30000). */
  signerTimeoutMs?: number;
  /** Optional AbortSignal to cancel external signing. */
  signal?: AbortSignal;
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

function collectUsedFieldNames(objects: ReturnType<typeof parseIndirectObjects>): Set<string> {
  const used = new Set<string>();
  for (const obj of objects) {
    const sp = splitObjectStream(obj.bodyBytes);
    const body = stripPdfComments(
      decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes),
    );
    for (const m of body.matchAll(/\/T\s*(\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]+>)/g)) {
      if (m[1]) used.add(decodePdfStringBytes(m[1]));
    }
  }
  return used;
}

function resolveSignatureFieldName(
  requested: string | undefined,
  objects: ReturnType<typeof parseIndirectObjects>,
): string {
  const used = collectUsedFieldNames(objects);
  const trimmed = requested?.trim();
  if (trimmed) {
    return pickUniqueFieldName(trimmed, used, new Set(), new Map());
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
  if (options.signal?.aborted) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Signing was aborted before starting.");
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

function appendSignatureStructureObjects(
  objMap: ReadonlyMap<number, string>,
  generations: ReadonlyMap<number, number>,
  pageObjNum: number,
  catalogObjNum: number,
  widgetRef: string,
  allocObj: () => number,
  pushBody: (num: number, body: string) => void,
): void {
  const pageDict = editDictionary(objMap.get(pageObjNum) ?? "");
  const pageRes = appendUniquePdfRefs(
    pageDict,
    "Annots",
    [widgetRef],
    objMap,
    generations,
    pushBody,
    "/Annots",
  );
  if (pageRes.updatedInline) pushBody(pageObjNum, pageRes.dict);

  const catalogDict = editDictionary(objMap.get(catalogObjNum) ?? "");
  const acro = resolveCatalogAcroFormDict(catalogDict, objMap, generations);
  if (!acro.exists) {
    const acroObjNum = allocObj();
    pushBody(acroObjNum, `<< /Fields [${widgetRef}] /SigFlags 3 >>`);
    pushBody(
      catalogObjNum,
      updateDictionary(catalogDict, new Map([["AcroForm", `${acroObjNum} 0 R`]])),
    );
    return;
  }
  const fieldsRes = appendUniquePdfRefs(
    acro.dict,
    "Fields",
    [widgetRef],
    objMap,
    generations,
    pushBody,
    "AcroForm /Fields",
  );
  let nextAcro = fieldsRes.dict;
  let acroChanged = fieldsRes.updatedInline;
  if (!acro.fields.has("SigFlags")) {
    nextAcro = updateDictionary(nextAcro, new Map([["SigFlags", "3"]]));
    acroChanged = true;
  }
  if (!acroChanged) return;
  if (acro.objNum !== null) {
    pushBody(acro.objNum, nextAcro);
  } else {
    pushBody(catalogObjNum, updateDictionary(catalogDict, new Map([["AcroForm", nextAcro]])));
  }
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
  const before = capturePdfDocumentState(pdfBytes);
  const { objects, generations, trailer, size } = before.source;
  const rootObjNum = before.rootObjNum;
  const targetPageIdx = options.pageIndex ?? 0;
  if (targetPageIdx < 0 || targetPageIdx >= before.pageCount) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot sign PDF: pageIndex ${targetPageIdx} is out of range (0..${Math.max(0, before.pageCount - 1)}).`,
    );
  }
  const targetPage = before.pages[targetPageIdx];
  const pageObj = targetPage
    ? objects.find((o) => o.objectNumber === targetPage.objNum)
    : undefined;
  const catalogObj = objects.find((o) => o.objectNumber === rootObjNum);
  if (!catalogObj || !pageObj) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot sign PDF: catalog or target page is not directly accessible (compressed /ObjStm).",
    );
  }
  const objMap = before.objMap;
  let nextObjNum = size;
  const allocObj = () => nextObjNum++;
  const sigObjNum = allocObj();
  const widgetObjNum = allocObj();
  const widgetRef = `${widgetObjNum} 0 R`;
  const fieldName = resolveSignatureFieldName(options.fieldName, objects);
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
    `/P ${pageObj.objectNumber} ${pageObj.generationNumber} R`,
  ];

  const sigDictStr = buildSignatureDict(options, placeholderHex);
  const sigObjBytes = encodeRawLatin1(`${sigObjNum} 0 obj\n${sigDictStr}\nendobj\n`);
  const widgetObjBytes = encodeRawLatin1(
    `${widgetObjNum} 0 obj\n<< ${widgetParts.join(" ")} >>\nendobj\n`,
  );

  // Validate and stage structure updates before computing byte offsets so unresolvable
  // /AcroForm, /Fields, or /Annots entries throw without producing partial output (#1326, #1426).
  const stagedBodies: { num: number; body: string }[] = [];
  appendSignatureStructureObjects(
    objMap,
    generations,
    pageObj.objectNumber,
    rootObjNum,
    widgetRef,
    allocObj,
    (num, body) => stagedBodies.push({ num, body }),
  );

  const chunks: Uint8Array[] = [pdfBytes];
  const offsets = new Map<number, number>();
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
    offsets.set(num, offset);
    return offset;
  };

  const sigOffset = pushObj(sigObjNum, sigObjBytes);
  pushObj(widgetObjNum, widgetObjBytes);
  for (const { num, body } of stagedBodies) {
    const gen = generations.get(num) ?? 0;
    pushObj(num, encodeRawLatin1(`${num} ${gen} obj\n${body}\nendobj\n`));
  }

  chunks.push(buildClassicTrailer(offsets, generations, cursor, { ...trailer, size: nextObjNum }));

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
  const rawSig = await runWithAbortAndTimeout(
    (signal) => options.externalSigner(digest, signedBytes, { signal }),
    {
      timeoutMs: options.signerTimeoutMs ?? DEFAULT_SIGNER_TIMEOUT_MS,
      signal: options.signal,
      label: "externalSigner",
      errorCode: "PAGE_OPERATION_FAILED",
    },
  );
  validateDerSignatureBytes(rawSig, "externalSigner", placeholderBytes);
  writeAsciiAt(
    out,
    contentsOpenIdx + 1,
    bytesToHex(rawSig)
      .toUpperCase()
      .padEnd(placeholderBytes * 2, "0"),
  );
  const after = capturePdfDocumentState(
    out,
    before.strictXref ? undefined : before.source.trailer.prevXref,
  );
  assertDocumentStatePreserved(before, after, pdfBytes, out, "signPdfBytes");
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
