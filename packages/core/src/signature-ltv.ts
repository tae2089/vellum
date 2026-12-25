import { VellumError } from "./errors.js";
import { bytesToHex, concatBytes } from "./pdf-crypto.js";
import { hasTrailerEncryptEntry, parseIndirectObjects } from "./pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import type {
  PdfSignatureInfo,
  PdfSignatureReport,
  RevocationSource,
  RevocationStatus,
  SignatureTimestampInfo,
  X509CertificateInfo,
} from "./types.js";

export interface RevocationCheckResult {
  status: Exclude<RevocationStatus, "not_checked">;
  source: RevocationSource;
  reason?: string;
  checkedAt?: string;
  nextUpdate?: string;
}

export interface RevocationProvider {
  checkRevocation(
    cert: X509CertificateInfo,
    issuerCert?: X509CertificateInfo | null,
  ): Promise<RevocationCheckResult>;
}

export type TimestampDigestAlgorithm = "SHA-256" | "SHA-384" | "SHA-512";

export interface TimestampToken extends SignatureTimestampInfo {
  digestAlgorithm: TimestampDigestAlgorithm;
}

export interface TimestampProvider {
  requestTimestamp(
    digestHex: string,
    digestAlgorithm: TimestampDigestAlgorithm,
  ): Promise<TimestampToken>;
}

export interface LtvEnrichOptions {
  revocationProvider?: RevocationProvider;
  timestampProvider?: TimestampProvider;
  issuerCert?: X509CertificateInfo | null;
  digestAlgorithm?: TimestampDigestAlgorithm;
  /** Original PDF bytes required when requesting SHA-384 or SHA-512 RFC 3161 timestamps. */
  pdfBytes?: Uint8Array;
  /** Indicates whether the PDF catalog already contains a valid `/DSS` dictionary. */
  hasDss?: boolean;
}

async function resolveRevocation(
  cert: X509CertificateInfo | null | undefined,
  options: LtvEnrichOptions,
): Promise<RevocationCheckResult | null> {
  if (!cert || !options.revocationProvider) {
    return null;
  }
  try {
    return await options.revocationProvider.checkRevocation(cert, options.issuerCert);
  } catch {
    return { status: "unknown", source: "none", reason: "provider_error" };
  }
}

async function computeTimestampDigest(
  sig: PdfSignatureInfo,
  alg: TimestampDigestAlgorithm,
  pdfBytes?: Uint8Array,
): Promise<{ digestHex?: string; error?: string }> {
  if (alg === "SHA-256") {
    return sig.digestSha256 ? { digestHex: sig.digestSha256 } : { error: "missing_sha256_digest" };
  }
  if (!pdfBytes) {
    return { error: `pdf_bytes_required_for_${alg.toLowerCase()}` };
  }
  const [o1, l1, o2, l2] = sig.byteRange;
  if (o1 + l1 > pdfBytes.byteLength || o2 + l2 > pdfBytes.byteLength) {
    return { error: "invalid_byte_range" };
  }
  const signed = concatBytes([pdfBytes.subarray(o1, o1 + l1), pdfBytes.subarray(o2, o2 + l2)]);
  if (typeof globalThis.crypto?.subtle?.digest !== "function") {
    return { error: `webcrypto_unavailable_for_${alg.toLowerCase()}` };
  }
  const buf = new ArrayBuffer(signed.byteLength);
  new Uint8Array(buf).set(signed);
  const hashed = new Uint8Array(await globalThis.crypto.subtle.digest(alg, buf));
  return { digestHex: bytesToHex(hashed) };
}

async function resolveTimestamp(
  sig: PdfSignatureInfo,
  options: LtvEnrichOptions,
): Promise<{ token: TimestampToken | null; error?: string }> {
  if (!options.timestampProvider) {
    return { token: null };
  }
  const alg = options.digestAlgorithm ?? "SHA-256";
  const digest = await computeTimestampDigest(sig, alg, options.pdfBytes);
  if (!digest.digestHex) {
    return { token: null, error: digest.error };
  }
  try {
    return { token: await options.timestampProvider.requestTimestamp(digest.digestHex, alg) };
  } catch (err) {
    const reason = err instanceof Error ? err.message : "tsa_request_failed";
    return { token: null, error: reason };
  }
}

/**
 * Enriches a Rust/WASM `PdfSignatureReport` using host-injected OCSP/CRL revocation
 * and RFC 3161 TSA timestamp adapters (CORS-safe via host proxy).
 */
export async function enrichSignatureReportWithLtv(
  report: PdfSignatureReport,
  options: LtvEnrichOptions,
): Promise<PdfSignatureReport> {
  if (!report.hasSignatures || report.signatures.length === 0) {
    return report;
  }
  const hasDss = options.hasDss === true;
  const signatures: PdfSignatureInfo[] = [];

  for (const sig of report.signatures) {
    const rev = await resolveRevocation(sig.certificate, options);
    const tsRes = await resolveTimestamp(sig, options);
    const revocationStatus = rev?.status ?? sig.revocationStatus ?? "not_checked";
    const revocationSource = rev?.source ?? sig.revocationSource ?? "none";
    const isRevoked = revocationStatus === "revoked";
    const nextStatus = isRevoked ? "certificate_revoked" : sig.status;
    const timestampToken = tsRes.token ?? sig.timestampToken ?? null;
    const ltvEnabled = Boolean(sig.ltvEnabled || (hasDss && timestampToken !== null));
    const updated: PdfSignatureInfo = {
      ...sig,
      status: nextStatus,
      revocationStatus,
      revocationSource,
      ...(rev?.reason ? { revocationReason: rev.reason } : {}),
      timestampToken,
      ...(tsRes.error ? { timestampError: tsRes.error } : {}),
      ltvEnabled,
      ...(isRevoked ? { cryptographicallyVerified: false } : {}),
    };
    signatures.push(updated);
  }

  const allCryptographicallyVerified =
    report.hasSignatures &&
    signatures.every(
      (s) => s.cryptographicallyVerified === true && s.revocationStatus !== "revoked",
    );
  const allValidStructure =
    report.hasSignatures &&
    signatures.every((s) => s.status === "valid" || s.status === "unverified");

  return {
    ...report,
    allValidStructure,
    allCryptographicallyVerified,
    signatures,
  };
}

export interface PadesLtvDssPayload {
  certs?: Uint8Array[];
  ocsps?: Uint8Array[];
  crls?: Uint8Array[];
  timestampTokenDer?: Uint8Array;
}

const ASCII_ENCODER = new TextEncoder();

function findRootObjectNumber(latin1: string): number {
  const match = latin1.match(/\/Root\s+(\d+)\s+\d+\s+R/);
  return match?.[1] ? Number.parseInt(match[1], 10) : 1;
}

function findPrevStartXref(latin1: string): number {
  const matches = [...latin1.matchAll(/startxref\s+(\d+)/g)];
  const last = matches.at(-1);
  return last?.[1] ? Number.parseInt(last[1], 10) : 0;
}

function findMaxObjectNumber(pdfBytes: Uint8Array, latin1: string): number {
  const objects = parseIndirectObjects(pdfBytes);
  let max = 0;
  for (const obj of objects) {
    if (obj.objectNumber > max) {
      max = obj.objectNumber;
    }
  }
  if (max === 0) {
    for (const match of latin1.matchAll(/(\d+)\s+\d+\s+obj\b/g)) {
      const n = Number.parseInt(match[1] ?? "0", 10);
      if (n > max) {
        max = n;
      }
    }
  }
  return max;
}

interface AppendedObject {
  objNum: number;
  offset: number;
}

function pushStreamObjects(
  blobs: Uint8Array[] | undefined,
  allocObj: () => number,
  pushObject: (objNum: number, body: Uint8Array) => void,
): number[] {
  if (!blobs || blobs.length === 0) {
    return [];
  }
  const refs: number[] = [];
  for (const blob of blobs) {
    const objNum = allocObj();
    const header = ASCII_ENCODER.encode(`<< /Length ${blob.byteLength} >>\nstream\n`);
    const footer = ASCII_ENCODER.encode("\nendstream");
    pushObject(objNum, concatBytes([header, blob, footer]));
    refs.push(objNum);
  }
  return refs;
}

function formatRefs(refs: number[]): string {
  return refs.map((n) => `${n} 0 R`).join(" ");
}

function buildDssDictionary(certRefs: number[], ocspRefs: number[], crlRefs: number[]): string {
  const parts: string[] = [];
  if (certRefs.length > 0) parts.push(`/Certs [${formatRefs(certRefs)}]`);
  if (ocspRefs.length > 0) parts.push(`/OCSPs [${formatRefs(ocspRefs)}]`);
  if (crlRefs.length > 0) parts.push(`/CRLs [${formatRefs(crlRefs)}]`);
  return `<< ${parts.join(" ")} >>`;
}

function buildIncrementalXref(
  entries: AppendedObject[],
  maxObjNum: number,
  prevXref: number,
  rootObjNum: number,
  xrefOffset: number,
  idEntry?: string | null,
): Uint8Array {
  const lines: string[] = ["xref"];
  for (const entry of entries) {
    const off = String(entry.offset).padStart(10, "0");
    lines.push(`${entry.objNum} 1`, `${off} 00000 n `);
  }
  const size = maxObjNum + 1;
  const idPart = idEntry ? ` /ID ${idEntry}` : "";
  lines.push(
    "trailer",
    `<< /Size ${size} /Root ${rootObjNum} 0 R /Prev ${prevXref}${idPart} >>`,
    "startxref",
    String(xrefOffset),
    "%%EOF\n",
  );
  return ASCII_ENCODER.encode(lines.join("\n"));
}

/**
 * Appends an incremental PDF update containing a `/DSS` (Document Security Store)
 * dictionary with embedded certificates, OCSP/CRL responses, and optional `/DocTimeStamp`.
 */
export function appendPadesLtvDssIncrement(
  pdfBytes: Uint8Array,
  payload: PadesLtvDssPayload,
): Uint8Array {
  const latin1 = decodeRawLatin1(pdfBytes);
  if (hasTrailerEncryptEntry(latin1)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "appendPadesLtvDssIncrement cannot incrementally update an encrypted PDF; decrypt the document first.",
    );
  }
  const idEntry = [...latin1.matchAll(/\/ID\s*(\[[^\]]*\])/g)].at(-1)?.[1] ?? null;
  const rootObjNum = findRootObjectNumber(latin1);
  const prevXref = findPrevStartXref(latin1);
  const existingObjects = parseIndirectObjects(pdfBytes);
  // Fail closed when catalog resides inside a compressed /ObjStm (#466).
  const existingCatalog = existingObjects.find((o) => o.objectNumber === rootObjNum);
  if (!existingCatalog) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot append LTV /DSS: catalog object is not directly accessible (compressed /ObjStm).",
    );
  }
  let nextObjNum = Math.max(findMaxObjectNumber(pdfBytes, latin1), rootObjNum) + 1;
  const allocObj = (): number => nextObjNum++;

  const chunks: Uint8Array[] = [pdfBytes];
  let cursor = pdfBytes.byteLength;
  const entries: AppendedObject[] = [];

  if (pdfBytes.length > 0 && pdfBytes[pdfBytes.length - 1] !== 0x0a) {
    const nl = encodeRawLatin1("\n");
    chunks.push(nl);
    cursor += nl.byteLength;
  }

  const pushObject = (objNum: number, body: Uint8Array): number => {
    const offset = cursor;
    const head = encodeRawLatin1(`${objNum} 0 obj\n`);
    const tail = encodeRawLatin1("\nendobj\n");
    chunks.push(head, body, tail);
    cursor += head.byteLength + body.byteLength + tail.byteLength;
    entries.push({ objNum, offset });
    return offset;
  };

  const certRefs = pushStreamObjects(payload.certs, allocObj, pushObject);
  const ocspRefs = pushStreamObjects(payload.ocsps, allocObj, pushObject);
  const crlRefs = pushStreamObjects(payload.crls, allocObj, pushObject);

  const dssObjNum = allocObj();
  pushObject(dssObjNum, encodeRawLatin1(buildDssDictionary(certRefs, ocspRefs, crlRefs)));

  const brSlot = "[0000000000 0000000000 0000000000 0000000000]";
  let tsPatch: { brOffset: number; contentsOpen: number; contentsClose: number } | null = null;
  if (payload.timestampTokenDer && payload.timestampTokenDer.byteLength > 0) {
    const tsObjNum = allocObj();
    const tokenHex = bytesToHex(payload.timestampTokenDer).toUpperCase();
    const tsDict = `<< /Type /Sig /SubFilter /ETSI.RFC3161 /DocTimeStamp true /ByteRange ${brSlot} /Contents <${tokenHex}> >>`;
    const tsOffset = pushObject(tsObjNum, encodeRawLatin1(tsDict));
    const headLen = encodeRawLatin1(`${tsObjNum} 0 obj\n`).byteLength;
    const brMarker = tsDict.indexOf(`/ByteRange ${brSlot}`) + "/ByteRange ".length;
    const cMarker = tsDict.indexOf(`/Contents <${tokenHex}>`) + "/Contents ".length;
    tsPatch = {
      brOffset: tsOffset + headLen + brMarker,
      contentsOpen: tsOffset + headLen + cMarker,
      contentsClose: tsOffset + headLen + cMarker + 1 + tokenHex.length + 1,
    };
  }

  // Preserve ALL existing catalog entries & raw high bytes when adding /DSS (#415, #474).
  const prevCatalogText = decodeRawLatin1(existingCatalog.bodyBytes);
  const withoutOldDss = prevCatalogText
    .replace(/\/DSS\s+\d+\s+\d+\s+R\b/g, "")
    .replace(/\/DSS\s*<<[\s\S]*?>>/g, "");
  const closeIdx = withoutOldDss.lastIndexOf(">>");
  const nextCatalogText =
    closeIdx >= 0
      ? `${withoutOldDss.slice(0, closeIdx).trimEnd()} /DSS ${dssObjNum} 0 R ${withoutOldDss.slice(closeIdx)}`
      : `${withoutOldDss} /DSS ${dssObjNum} 0 R`;
  pushObject(rootObjNum, encodeRawLatin1(nextCatalogText));

  const xrefOffset = cursor;
  const xrefBytes = buildIncrementalXref(
    entries,
    nextObjNum - 1,
    prevXref,
    rootObjNum,
    xrefOffset,
    idEntry,
  );
  chunks.push(xrefBytes);

  const out = concatBytes(chunks);
  if (tsPatch) {
    const br = [
      0,
      tsPatch.contentsOpen,
      tsPatch.contentsClose,
      out.byteLength - tsPatch.contentsClose,
    ];
    const brText = `[${br.map((n) => String(n).padStart(10, "0")).join(" ")}]`;
    out.set(encodeRawLatin1(brText), tsPatch.brOffset);
  }
  return out;
}
