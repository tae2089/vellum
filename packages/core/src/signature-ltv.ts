import { VellumError } from "./errors.js";
import { buildClassicTrailer } from "./pdf-classic-xref.js";
import { bytesToHex, concatBytes } from "./pdf-crypto.js";
import { editDictionary, updateDictionary } from "./pdf-edit-array.js";
import { hasTrailerEncryptBytes } from "./pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import {
  DEFAULT_TSA_TIMEOUT_MS,
  runWithAbortAndTimeout,
  validateDerSignatureBytes,
} from "./pdf-signing-guards.js";
import { assertDocumentStatePreserved, capturePdfDocumentState } from "./pdf-signing-integrity.js";
import {
  evaluateCertificateKeyStrength,
  type LtvEnrichOptions,
  type RevocationCheckResult,
  type RevocationProvider,
  resolveRevocation,
  resolveTimestamp,
  type TimestampDigestAlgorithm,
  type TimestampProvider,
  type TimestampToken,
  validateTimestampTokenForDigest,
} from "./signature-ltv-checks.js";
import {
  buildDssDictionary,
  computeLtvDigestHex,
  dedupePdfRefs,
  pushDssStreamObjects,
  readCoveredByteRange,
  readExistingDss,
  verifyEmbeddedDocTimestamp,
} from "./signature-ltv-dss.js";
import type { PdfSignatureInfo, PdfSignatureReport } from "./types.js";

export {
  evaluateCertificateKeyStrength,
  type LtvEnrichOptions,
  type RevocationCheckResult,
  type RevocationProvider,
  type TimestampDigestAlgorithm,
  type TimestampProvider,
  type TimestampToken,
};

async function enrichSingleSignature(
  sig: PdfSignatureInfo,
  options: LtvEnrichOptions,
  hasDss: boolean,
): Promise<PdfSignatureInfo> {
  const rev = await resolveRevocation(sig.certificate, options);
  const tsRes = await resolveTimestamp(sig, options);
  const revocationStatus = rev?.status ?? sig.revocationStatus ?? "not_checked";
  const revocationSource = rev?.source ?? sig.revocationSource ?? "none";
  const isRevoked = revocationStatus === "revoked";
  const timestampFailed = Boolean(tsRes.error);
  const timestampToken = timestampFailed ? null : (tsRes.token ?? sig.timestampToken ?? null);
  const certificate = sig.certificate
    ? {
        ...sig.certificate,
        weakKey: evaluateCertificateKeyStrength(
          sig.certificate,
          options.minRsaKeyBits ?? 2048,
          options.minEcKeyBits ?? 256,
        ),
      }
    : sig.certificate;
  return {
    ...sig,
    ...(certificate !== undefined ? { certificate } : {}),
    status: isRevoked ? "certificate_revoked" : sig.status,
    revocationStatus,
    revocationSource,
    ...(rev?.reason ? { revocationReason: rev.reason } : {}),
    timestampToken,
    ...(tsRes.error ? { timestampError: tsRes.error } : {}),
    ltvEnabled: timestampFailed
      ? false
      : Boolean(sig.ltvEnabled || (hasDss && timestampToken !== null)),
    ...(isRevoked ? { cryptographicallyVerified: false } : {}),
  };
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
    signatures.push(await enrichSingleSignature(sig, options, hasDss));
  }

  const requireRev = options.requireRevocationCheck === true;
  const allCryptographicallyVerified =
    report.hasSignatures &&
    signatures.every(
      (s) =>
        s.cryptographicallyVerified === true &&
        s.revocationStatus !== "revoked" &&
        (!requireRev || s.revocationStatus === "good"),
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
  /** Optional digest algorithm for verifying `timestampTokenDer` against final saved bytes (default: SHA-256). */
  timestampDigestAlgorithm?: TimestampDigestAlgorithm;
  /** Optional expected hex digest that must match the final saved content covered by `/DocTimeStamp`. */
  expectedTimestampDigestHex?: string;
  /** Optional verifier ensuring `timestampTokenDer` matches the finalized `/ByteRange` digest. */
  verifyTimestampToken?: (
    tokenDer: Uint8Array,
    finalDigestHex: string,
    algorithm: TimestampDigestAlgorithm,
  ) => boolean;
}

export interface PadesLtvAsyncTimestampOptions {
  timestampProvider: TimestampProvider;
  digestAlgorithm?: TimestampDigestAlgorithm;
  placeholderBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  requireTimestampDigestMatch?: boolean;
  verifyTimestampToken?: (
    token: TimestampToken,
    finalDigestHex: string,
    algorithm: TimestampDigestAlgorithm,
  ) => boolean;
}

export interface PadesLtvAsyncTimestampResult {
  bytes: Uint8Array;
  byteRange: [number, number, number, number];
  digestHex: string;
  digestAlgorithm: TimestampDigestAlgorithm;
  timestampToken: TimestampToken;
  ltvComplete: boolean;
}

const BYTE_RANGE_SLOT = "[0000000000 0000000000 0000000000 0000000000]";

function buildMergedDssIncrement(
  pdfBytes: Uint8Array,
  payload: Pick<PadesLtvDssPayload, "certs" | "ocsps" | "crls">,
  timestampHex: string | null,
) {
  if (hasTrailerEncryptBytes(pdfBytes)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "appendPadesLtvDssIncrement cannot incrementally update an encrypted PDF; decrypt the document first.",
    );
  }
  const before = capturePdfDocumentState(pdfBytes);
  const { objects: existingObjects, generations, size, trailer } = before.source;
  const rootObjNum = before.rootObjNum;
  const existingCatalog = existingObjects.find((o) => o.objectNumber === rootObjNum);
  if (!existingCatalog) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot append LTV /DSS: catalog object is not directly accessible (compressed /ObjStm).",
    );
  }
  const catalogDict = editDictionary(decodeRawLatin1(existingCatalog.bodyBytes));
  const priorDss = readExistingDss(catalogDict, before.objMap, generations);

  let nextObjNum = size;
  const allocObj = (): number => nextObjNum++;
  const chunks: Uint8Array[] = [pdfBytes];
  let cursor = pdfBytes.byteLength;
  const offsets = new Map<number, number>();
  if (pdfBytes.length > 0 && pdfBytes[pdfBytes.length - 1] !== 0x0a) {
    const nl = encodeRawLatin1("\n");
    chunks.push(nl);
    cursor += nl.byteLength;
  }
  const pushObject = (objNum: number, body: Uint8Array): number => {
    const offset = cursor;
    const head = encodeRawLatin1(`${objNum} ${generations.get(objNum) ?? 0} obj\n`);
    const tail = encodeRawLatin1("\nendobj\n");
    chunks.push(head, body, tail);
    cursor += head.byteLength + body.byteLength + tail.byteLength;
    offsets.set(objNum, offset);
    return offset;
  };

  const certRefs = dedupePdfRefs(
    priorDss.certs,
    pushDssStreamObjects(payload.certs, allocObj, pushObject),
  );
  const ocspRefs = dedupePdfRefs(
    priorDss.ocsps,
    pushDssStreamObjects(payload.ocsps, allocObj, pushObject),
  );
  const crlRefs = dedupePdfRefs(
    priorDss.crls,
    pushDssStreamObjects(payload.crls, allocObj, pushObject),
  );
  const dssObjNum = allocObj();
  pushObject(
    dssObjNum,
    encodeRawLatin1(buildDssDictionary(certRefs, ocspRefs, crlRefs, priorDss.extras)),
  );

  let tsPatch: { brOffset: number; contentsOpen: number; contentsClose: number } | null = null;
  if (timestampHex !== null) {
    const tsObjNum = allocObj();
    const tsDict = `<< /Type /Sig /SubFilter /ETSI.RFC3161 /DocTimeStamp true /ByteRange ${BYTE_RANGE_SLOT} /Contents <${timestampHex}> >>`;
    const tsOffset = pushObject(tsObjNum, encodeRawLatin1(tsDict));
    const headLen = encodeRawLatin1(`${tsObjNum} 0 obj\n`).byteLength;
    const brMarker = tsDict.indexOf(`/ByteRange ${BYTE_RANGE_SLOT}`) + "/ByteRange ".length;
    const cMarker = tsDict.indexOf(`/Contents <${timestampHex}>`) + "/Contents ".length;
    tsPatch = {
      brOffset: tsOffset + headLen + brMarker,
      contentsOpen: tsOffset + headLen + cMarker,
      contentsClose: tsOffset + headLen + cMarker + 1 + timestampHex.length + 1,
    };
  }

  const nextCatalogText = updateDictionary(catalogDict, new Map([["DSS", `${dssObjNum} 0 R`]]));
  pushObject(rootObjNum, encodeRawLatin1(nextCatalogText));
  chunks.push(buildClassicTrailer(offsets, generations, cursor, { ...trailer, size: nextObjNum }));
  const out = concatBytes(chunks);
  let byteRange: [number, number, number, number] | null = null;
  if (tsPatch) {
    byteRange = [
      0,
      tsPatch.contentsOpen,
      tsPatch.contentsClose,
      out.byteLength - tsPatch.contentsClose,
    ];
    const brText = `[${byteRange.map((n) => String(n).padStart(10, "0")).join(" ")}]`;
    out.set(encodeRawLatin1(brText), tsPatch.brOffset);
  }
  return { before, out, tsPatch, byteRange };
}

/**
 * Appends an incremental PDF update containing a merged `/DSS` (Document Security Store)
 * dictionary retaining prior certs/OCSPs/CRLs, optional validated `/DocTimeStamp`,
 * and before/after page-count/content integrity checks.
 */
export function appendPadesLtvDssIncrement(
  pdfBytes: Uint8Array,
  payload: PadesLtvDssPayload,
): Uint8Array {
  const hasTimestamp = Boolean(
    payload.timestampTokenDer && payload.timestampTokenDer.byteLength > 0,
  );
  if (hasTimestamp && payload.timestampTokenDer) {
    validateDerSignatureBytes(payload.timestampTokenDer, "DocTimeStamp");
  }
  const timestampHex =
    hasTimestamp && payload.timestampTokenDer
      ? bytesToHex(payload.timestampTokenDer).toUpperCase()
      : null;
  const { before, out, byteRange } = buildMergedDssIncrement(pdfBytes, payload, timestampHex);
  if (hasTimestamp && payload.timestampTokenDer && byteRange) {
    verifyEmbeddedDocTimestamp(
      payload.timestampTokenDer,
      readCoveredByteRange(out, byteRange),
      payload,
    );
  }
  const after = capturePdfDocumentState(
    out,
    before.strictXref ? undefined : before.source.trailer.prevXref,
  );
  assertDocumentStatePreserved(before, after, pdfBytes, out, "appendPadesLtvDssIncrement");
  return out;
}

/**
 * Merges `/DSS` entries, requests an RFC 3161 `/DocTimeStamp` over the exact final saved bytes
 * with timeout/abort enforcement, verifies digest binding, and preserves document contents.
 */
export async function appendPadesLtvDssIncrementWithTimestamp(
  pdfBytes: Uint8Array,
  payload: Pick<PadesLtvDssPayload, "certs" | "ocsps" | "crls">,
  options: PadesLtvAsyncTimestampOptions,
): Promise<PadesLtvAsyncTimestampResult> {
  const alg = options.digestAlgorithm ?? "SHA-256";
  const placeholderBytes = Math.max(64, options.placeholderBytes ?? 4096);
  const { before, out, tsPatch, byteRange } = buildMergedDssIncrement(
    pdfBytes,
    payload,
    "0".repeat(placeholderBytes * 2),
  );
  if (!tsPatch || !byteRange) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Failed to allocate /DocTimeStamp slot.");
  }
  const digestHex = computeLtvDigestHex(readCoveredByteRange(out, byteRange), alg);
  const rawToken = await runWithAbortAndTimeout(
    (signal) => options.timestampProvider.requestTimestamp(digestHex, alg, { signal }),
    {
      timeoutMs: options.timeoutMs ?? DEFAULT_TSA_TIMEOUT_MS,
      signal: options.signal,
      label: "TSA DocTimeStamp request",
      errorCode: "PAGE_OPERATION_FAILED",
    },
  );
  const checked = validateTimestampTokenForDigest(rawToken, digestHex, alg, {
    requireTimestampDigestMatch: options.requireTimestampDigestMatch !== false,
    verifyTimestampToken: options.verifyTimestampToken,
  });
  if (!checked.valid) {
    throw new VellumError("PAGE_OPERATION_FAILED", `DocTimeStamp rejected: ${checked.error}.`);
  }
  validateDerSignatureBytes(checked.token.tokenDer, "DocTimeStamp", placeholderBytes);
  const tokenHex = bytesToHex(checked.token.tokenDer)
    .toUpperCase()
    .padEnd(placeholderBytes * 2, "0");
  out.set(encodeRawLatin1(tokenHex), tsPatch.contentsOpen + 1);
  const after = capturePdfDocumentState(
    out,
    before.strictXref ? undefined : before.source.trailer.prevXref,
  );
  assertDocumentStatePreserved(
    before,
    after,
    pdfBytes,
    out,
    "appendPadesLtvDssIncrementWithTimestamp",
  );
  return {
    bytes: out,
    byteRange,
    digestHex,
    digestAlgorithm: alg,
    timestampToken: checked.token,
    ltvComplete: true,
  };
}
