import { bytesToHex, concatBytes } from "./pdf-crypto.js";
import { parseIndirectObjects } from "./pdf-object-parser.js";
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

async function resolveTimestamp(
  sig: PdfSignatureInfo,
  options: LtvEnrichOptions,
): Promise<TimestampToken | null> {
  if (!options.timestampProvider || !sig.digestSha256) {
    return null;
  }
  try {
    return await options.timestampProvider.requestTimestamp(
      sig.digestSha256,
      options.digestAlgorithm ?? "SHA-256",
    );
  } catch {
    return null;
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
    const ts = await resolveTimestamp(sig, options);
    const revocationStatus = rev?.status ?? sig.revocationStatus ?? "not_checked";
    const revocationSource = rev?.source ?? sig.revocationSource ?? "none";
    const isRevoked = revocationStatus === "revoked";
    const nextStatus = isRevoked ? "certificate_revoked" : sig.status;
    const timestampToken = ts ?? sig.timestampToken ?? null;
    const ltvEnabled = Boolean(sig.ltvEnabled || (hasDss && timestampToken !== null));
    const updated: PdfSignatureInfo = {
      ...sig,
      status: nextStatus,
      revocationStatus,
      revocationSource,
      ...(rev?.reason ? { revocationReason: rev.reason } : {}),
      timestampToken,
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

function decodeLatin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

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
): Uint8Array {
  const lines: string[] = ["xref"];
  for (const entry of entries) {
    const off = String(entry.offset).padStart(10, "0");
    lines.push(`${entry.objNum} 1`, `${off} 00000 n `);
  }
  const size = maxObjNum + 1;
  lines.push(
    "trailer",
    `<< /Size ${size} /Root ${rootObjNum} 0 R /Prev ${prevXref} >>`,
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
  const latin1 = decodeLatin1(pdfBytes);
  const rootObjNum = findRootObjectNumber(latin1);
  const prevXref = findPrevStartXref(latin1);
  let nextObjNum = Math.max(findMaxObjectNumber(pdfBytes, latin1), rootObjNum) + 1;
  const allocObj = (): number => nextObjNum++;

  const chunks: Uint8Array[] = [pdfBytes];
  let cursor = pdfBytes.byteLength;
  const entries: AppendedObject[] = [];

  if (pdfBytes.length > 0 && pdfBytes[pdfBytes.length - 1] !== 0x0a) {
    const nl = ASCII_ENCODER.encode("\n");
    chunks.push(nl);
    cursor += nl.byteLength;
  }

  const pushObject = (objNum: number, body: Uint8Array): void => {
    const offset = cursor;
    const head = ASCII_ENCODER.encode(`${objNum} 0 obj\n`);
    const tail = ASCII_ENCODER.encode("\nendobj\n");
    chunks.push(head, body, tail);
    cursor += head.byteLength + body.byteLength + tail.byteLength;
    entries.push({ objNum, offset });
  };

  const certRefs = pushStreamObjects(payload.certs, allocObj, pushObject);
  const ocspRefs = pushStreamObjects(payload.ocsps, allocObj, pushObject);
  const crlRefs = pushStreamObjects(payload.crls, allocObj, pushObject);

  const dssObjNum = allocObj();
  pushObject(dssObjNum, ASCII_ENCODER.encode(buildDssDictionary(certRefs, ocspRefs, crlRefs)));

  if (payload.timestampTokenDer && payload.timestampTokenDer.byteLength > 0) {
    const tsObjNum = allocObj();
    const tokenHex = bytesToHex(payload.timestampTokenDer);
    const tsDict = `<< /Type /Sig /SubFilter /ETSI.RFC3161 /DocTimeStamp true /ByteRange [0 ${cursor} ${cursor + tokenHex.length + 2} 0] /Contents <${tokenHex}> >>`;
    pushObject(tsObjNum, ASCII_ENCODER.encode(tsDict));
  }

  pushObject(rootObjNum, ASCII_ENCODER.encode(`<< /Type /Catalog /DSS ${dssObjNum} 0 R >>`));

  const xrefOffset = cursor;
  const xrefBytes = buildIncrementalXref(entries, nextObjNum - 1, prevXref, rootObjNum, xrefOffset);
  chunks.push(xrefBytes);

  return concatBytes(chunks);
}
