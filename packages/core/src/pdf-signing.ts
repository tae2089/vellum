import { VellumError } from "./errors.js";
import { bytesToHex, concatBytes } from "./pdf-crypto.js";
import { parseIndirectObjects } from "./pdf-object-parser.js";
import { sha256Bytes } from "./pdf-sha.js";

const ASCII_ENCODER = new TextEncoder();
const LATIN1_DECODER = new TextDecoder("latin1");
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
  const pad = (n: number) => String(n).padStart(2, "0");
  return `D:${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(
    date.getUTCHours(),
  )}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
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
  pageIndex: number,
): ReturnType<typeof parseIndirectObjects>[number] | null {
  const pageObjs = objects.filter((o) =>
    /\/Type\s*\/Page\b(?!s)/.test(LATIN1_DECODER.decode(o.bodyBytes)),
  );
  return pageObjs[pageIndex] ?? pageObjs[0] ?? null;
}

function writeAsciiAt(target: Uint8Array, offset: number, text: string): void {
  const encoded = ASCII_ENCODER.encode(text);
  target.set(encoded, offset);
}

function validateSignInput(pdfBytes: Uint8Array, options: PdfSignOptions): void {
  if (pdfBytes.length < 8 || LATIN1_DECODER.decode(pdfBytes.subarray(0, 5)) !== "%PDF-") {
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
  const inlineAcro = /\/AcroForm\s*<<([\s\S]*?)>>/;
  if (inlineAcro.test(catalogBody)) {
    const updated = catalogBody.replace(inlineAcro, (_, inner: string) => {
      const withField = appendRefToArrayDict(`<<${inner}>>`, "/Fields", widgetRef);
      return /\/SigFlags\b/.test(withField)
        ? `/AcroForm ${withField}`
        : `/AcroForm ${withField.replace(/>>\s*$/, " /SigFlags 3 >>")}`;
    });
    return { catalogBody: updated };
  }
  const refAcro = /\/AcroForm\s+(\d+)\s+\d+\s+R/.exec(catalogBody);
  if (refAcro?.[1]) {
    const acroNum = Number.parseInt(refAcro[1], 10);
    const existing = objects.find((o) => o.objectNumber === acroNum);
    if (existing) {
      let body = appendRefToArrayDict(
        LATIN1_DECODER.decode(existing.bodyBytes),
        "/Fields",
        widgetRef,
      );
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
  pageObj: ReturnType<typeof parseIndirectObjects>[number] | null,
  rootObjNum: number,
  widgetRef: string,
  allocObj: () => number,
  pushObj: (num: number, raw: Uint8Array) => number,
): void {
  if (pageObj) {
    const updatedPage = appendRefToArrayDict(
      LATIN1_DECODER.decode(pageObj.bodyBytes),
      "/Annots",
      widgetRef,
    );
    pushObj(
      pageObj.objectNumber,
      ASCII_ENCODER.encode(`${pageObj.objectNumber} 0 obj\n${updatedPage}\nendobj\n`),
    );
  }
  const catalogObj = objects.find((o) => o.objectNumber === rootObjNum);
  if (catalogObj) {
    const res = updateCatalogWithAcroForm(
      LATIN1_DECODER.decode(catalogObj.bodyBytes),
      widgetRef,
      objects,
      allocObj,
    );
    if (res.extraObj) {
      pushObj(
        res.extraObj.num,
        ASCII_ENCODER.encode(`${res.extraObj.num} 0 obj\n${res.extraObj.body}\nendobj\n`),
      );
    }
    pushObj(rootObjNum, ASCII_ENCODER.encode(`${rootObjNum} 0 obj\n${res.catalogBody}\nendobj\n`));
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
  const objects = parseIndirectObjects(pdfBytes);
  const fullText = LATIN1_DECODER.decode(pdfBytes);
  const rootMatch = /\/Root\s+(\d+\s+\d+\s+R)/.exec(fullText);
  if (objects.length === 0 || !rootMatch?.[1]) {
    throw new VellumError("UNSUPPORTED_FORMAT", "Cannot sign PDF without valid catalog root.");
  }

  const rootObjNum = Number.parseInt(rootMatch[1].split(/\s+/)[0] ?? "1", 10);
  let nextObjNum = objects.reduce((max, o) => Math.max(max, o.objectNumber), rootObjNum) + 1;
  const allocObj = () => nextObjNum++;
  const sigObjNum = allocObj();
  const widgetObjNum = allocObj();
  const widgetRef = `${widgetObjNum} 0 R`;
  const prevXref = findPrevStartXref(fullText);
  const pageObj = findTargetPageObject(objects, options.pageIndex ?? 0);
  const fieldName = options.fieldName?.trim() || "Signature1";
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
    ...(pageObj ? [`/P ${pageObj.objectNumber} 0 R`] : []),
  ];

  const sigDictStr = buildSignatureDict(options, placeholderHex);
  const sigObjBytes = ASCII_ENCODER.encode(`${sigObjNum} 0 obj\n${sigDictStr}\nendobj\n`);
  const widgetObjBytes = ASCII_ENCODER.encode(
    `${widgetObjNum} 0 obj\n<< ${widgetParts.join(" ")} >>\nendobj\n`,
  );

  const chunks: Uint8Array[] = [pdfBytes];
  const entries: Array<{ num: number; offset: number }> = [];
  let cursor = pdfBytes.byteLength;
  if (pdfBytes.length > 0 && pdfBytes[pdfBytes.length - 1] !== 0x0a) {
    const nl = ASCII_ENCODER.encode("\n");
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
  appendSignatureStructureObjects(objects, pageObj, rootObjNum, widgetRef, allocObj, pushObj);

  const xrefOffset = cursor;
  const xrefLines = ["xref"];
  for (const e of entries) {
    xrefLines.push(`${e.num} 1`, `${String(e.offset).padStart(10, "0")} 00000 n `);
  }
  const prevPart = prevXref !== null ? `/Prev ${prevXref} ` : "";
  xrefLines.push(
    "trailer",
    `<< /Size ${nextObjNum} /Root ${rootMatch[1]} ${prevPart}>>`,
    "startxref",
    String(xrefOffset),
    "%%EOF\n",
  );
  chunks.push(ASCII_ENCODER.encode(xrefLines.join("\n")));

  const out = concatBytes(chunks);
  const sigHeaderLen = ASCII_ENCODER.encode(`${sigObjNum} 0 obj\n`).byteLength;
  const sigDictBytes = ASCII_ENCODER.encode(sigDictStr);
  const sigDictLatin1 = LATIN1_DECODER.decode(sigDictBytes);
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
