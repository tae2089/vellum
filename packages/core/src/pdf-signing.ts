import { VellumError } from "./errors.js";
import { bytesToHex, concatBytes } from "./pdf-crypto.js";
import { parseIndirectObjects } from "./pdf-object-parser.js";
import { sha256Bytes } from "./pdf-sha.js";

const ASCII_ENCODER = new TextEncoder();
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

function decodeLatin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

function escapePdfString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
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
): number | null {
  const pageObjs = objects
    .filter((o) => /\/Type\s*\/Page\b(?!s)/.test(decodeLatin1(o.bodyBytes)))
    .map((o) => o.objectNumber);
  return pageObjs[pageIndex] ?? pageObjs[0] ?? null;
}

function writeAsciiAt(target: Uint8Array, offset: number, text: string): void {
  const encoded = ASCII_ENCODER.encode(text);
  target.set(encoded, offset);
}

function validateSignInput(pdfBytes: Uint8Array, options: PdfSignOptions): void {
  if (pdfBytes.length < 8 || decodeLatin1(pdfBytes.subarray(0, 5)) !== "%PDF-") {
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
  if (options.signerName) sigMeta.push(`/Name (${escapePdfString(options.signerName)})`);
  if (options.reason) sigMeta.push(`/Reason (${escapePdfString(options.reason)})`);
  if (options.location) sigMeta.push(`/Location (${escapePdfString(options.location)})`);
  return `<< ${sigMeta.join(" ")} >>`;
}

/**
 * Appends an incremental PDF signature update (`/Type /Sig`, `/Filter /Adobe.PPKLite`,
 * `/SubFilter /adbe.pkcs7.detached`) with exact fixed-width `/ByteRange`, hashes the
 * covered byte slices with SHA-256, invokes `options.externalSigner`, and embeds
 * the returned DER-encoded CMS/PKCS#7 bytes inside `/Contents <...>`.
 */
export async function signPdfBytes(
  pdfBytes: Uint8Array,
  options: PdfSignOptions,
): Promise<PdfSignResult> {
  validateSignInput(pdfBytes, options);
  const objects = parseIndirectObjects(pdfBytes);
  const fullText = decodeLatin1(pdfBytes);
  const rootMatch = /\/Root\s+(\d+\s+\d+\s+R)/.exec(fullText);
  if (objects.length === 0 || !rootMatch?.[1]) {
    throw new VellumError("UNSUPPORTED_FORMAT", "Cannot sign PDF without valid catalog root.");
  }

  const maxObjNum = objects.reduce((max, o) => Math.max(max, o.objectNumber), 0);
  const sigObjNum = maxObjNum + 1;
  const widgetObjNum = maxObjNum + 2;
  const prevXref = findPrevStartXref(fullText);
  const pageObjNum = findTargetPageObject(objects, options.pageIndex ?? 0);
  const fieldName = options.fieldName?.trim() || "Signature1";
  const placeholderBytes = Math.max(64, options.placeholderBytes ?? DEFAULT_PLACEHOLDER_BYTES);
  const placeholderHex = "0".repeat(placeholderBytes * 2);
  const rect = options.rect ?? [36, 36, 220, 96];

  const widgetParts = [
    "/Type /Annot",
    "/Subtype /Widget",
    "/FT /Sig",
    `/T (${escapePdfString(fieldName)})`,
    `/V ${sigObjNum} 0 R`,
    `/Rect [${rect.join(" ")}]`,
    "/F 132",
    ...(pageObjNum !== null ? [`/P ${pageObjNum} 0 R`] : []),
  ];

  const sigObjStr = `${sigObjNum} 0 obj\n${buildSignatureDict(options, placeholderHex)}\nendobj\n`;
  const widgetObjStr = `${widgetObjNum} 0 obj\n<< ${widgetParts.join(" ")} >>\nendobj\n`;
  const prefixSep = pdfBytes[pdfBytes.length - 1] === 0x0a ? "" : "\n";
  const sigOffset = pdfBytes.length + prefixSep.length;
  const widgetOffset = sigOffset + sigObjStr.length;
  const xrefOffset = widgetOffset + widgetObjStr.length;
  const xref = `xref\n${sigObjNum} 2\n${String(sigOffset).padStart(10, "0")} 00000 n \n${String(widgetOffset).padStart(10, "0")} 00000 n \n`;
  const prevPart = prevXref !== null ? `/Prev ${prevXref} ` : "";
  const trailer = `trailer\n<< /Size ${widgetObjNum + 1} /Root ${rootMatch[1]} ${prevPart}>>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  const out = concatBytes([
    pdfBytes,
    ASCII_ENCODER.encode(`${prefixSep}${sigObjStr}${widgetObjStr}${xref}${trailer}`),
  ]);

  const contentsMarker = sigObjStr.indexOf(`/Contents <${placeholderHex}>`);
  const byteRangeMarker = sigObjStr.indexOf(`/ByteRange ${BYTE_RANGE_SLOT}`);
  const contentsOpenIdx = sigOffset + contentsMarker + "/Contents ".length;
  const contentsCloseIdx = contentsOpenIdx + 1 + placeholderHex.length;
  const br: [number, number, number, number] = [
    0,
    contentsOpenIdx,
    contentsCloseIdx + 1,
    out.length - (contentsCloseIdx + 1),
  ];
  writeAsciiAt(
    out,
    sigOffset + byteRangeMarker + "/ByteRange ".length,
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
