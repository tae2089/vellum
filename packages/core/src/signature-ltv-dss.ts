import { VellumError } from "./errors.js";
import { attachmentFields } from "./pdf-attachment-values.js";
import { bytesToHex, concatBytes } from "./pdf-crypto.js";
import { editDictionary } from "./pdf-edit-array.js";
import { resolveIndirectPdfRefArray } from "./pdf-form-fields-array.js";
import { pdfReferenceStrings } from "./pdf-reference-scan.js";
import { sha256Bytes, sha384Bytes, sha512Bytes } from "./pdf-sha.js";
import { extractRfc3161MessageImprint } from "./pdf-signing-guards.js";
import type { TimestampDigestAlgorithm } from "./signature-ltv-checks.js";

const ASCII_ENCODER = new TextEncoder();
const INDIRECT_REF_RE = /^(\d{1,10})\s+(\d{1,5})\s+R$/;

export function computeLtvDigestHex(data: Uint8Array, alg: TimestampDigestAlgorithm): string {
  if (alg === "SHA-384") return bytesToHex(sha384Bytes(data));
  if (alg === "SHA-512") return bytesToHex(sha512Bytes(data));
  return bytesToHex(sha256Bytes(data));
}

export function readCoveredByteRange(
  bytes: Uint8Array,
  br: [number, number, number, number],
): Uint8Array {
  return concatBytes([bytes.subarray(br[0], br[0] + br[1]), bytes.subarray(br[2], br[2] + br[3])]);
}

export interface EmbeddedTimestampCheckOptions {
  timestampDigestAlgorithm?: TimestampDigestAlgorithm;
  expectedTimestampDigestHex?: string;
  verifyTimestampToken?: (
    tokenDer: Uint8Array,
    finalDigestHex: string,
    algorithm: TimestampDigestAlgorithm,
  ) => boolean;
}

export function verifyEmbeddedDocTimestamp(
  tokenDer: Uint8Array,
  coveredBytes: Uint8Array,
  payload: EmbeddedTimestampCheckOptions,
): void {
  const alg = payload.timestampDigestAlgorithm ?? "SHA-256";
  const finalDigestHex = computeLtvDigestHex(coveredBytes, alg);
  const imprint = extractRfc3161MessageImprint(tokenDer);
  if (imprint) {
    if (imprint.digestAlgorithm && imprint.digestAlgorithm !== alg) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Timestamp token hash algorithm does not match requested algorithm.",
      );
    }
    if (imprint.hashedMessageHex.toLowerCase() !== finalDigestHex.toLowerCase()) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Timestamp token message imprint does not match final saved document content.",
      );
    }
  }
  if (
    payload.expectedTimestampDigestHex !== undefined &&
    payload.expectedTimestampDigestHex.trim().toLowerCase() !== finalDigestHex.toLowerCase()
  ) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Timestamp token digest does not match final saved document content.",
    );
  }
  if (
    payload.verifyTimestampToken &&
    !payload.verifyTimestampToken(tokenDer, finalDigestHex, alg)
  ) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Timestamp token verification failed for final saved document content.",
    );
  }
}

export interface ExistingDssState {
  certs: string[];
  ocsps: string[];
  crls: string[];
  extras: Map<string, string>;
}

export function pushDssStreamObjects(
  blobs: Uint8Array[] | undefined,
  allocObj: () => number,
  pushObject: (objNum: number, body: Uint8Array) => void,
): string[] {
  if (!blobs || blobs.length === 0) return [];
  const refs: string[] = [];
  for (const blob of blobs) {
    const objNum = allocObj();
    const header = ASCII_ENCODER.encode(`<< /Length ${blob.byteLength} >>\nstream\n`);
    const footer = ASCII_ENCODER.encode("\nendstream");
    pushObject(objNum, concatBytes([header, blob, footer]));
    refs.push(`${objNum} 0 R`);
  }
  return refs;
}

export function dedupePdfRefs(existing: readonly string[], additions: readonly string[]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const ref of [...existing, ...additions]) {
    const normalized = ref.replace(/\s+/g, " ").trim();
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      merged.push(normalized);
    }
  }
  return merged;
}

function readExistingDssArray(
  fields: ReadonlyMap<string, string>,
  key: "Certs" | "OCSPs" | "CRLs",
  objMap: ReadonlyMap<number, string>,
  generations: ReadonlyMap<number, number>,
): string[] {
  const raw = fields.get(key);
  if (!raw || raw === "null") return [];
  const indirect = resolveIndirectPdfRefArray(raw, objMap, generations, `/DSS /${key}`);
  if (indirect) return indirect.refs;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
    throw new VellumError("PAGE_OPERATION_FAILED", `Cannot preserve existing /DSS /${key} entry.`);
  }
  return pdfReferenceStrings(trimmed.slice(1, -1));
}

/** Reads and validates an existing catalog `/DSS` dictionary (indirect or inline) for merging. */
export function readExistingDss(
  catalogDict: string,
  objMap: ReadonlyMap<number, string>,
  generations: ReadonlyMap<number, number>,
): ExistingDssState {
  const empty: ExistingDssState = { certs: [], ocsps: [], crls: [], extras: new Map() };
  const raw = attachmentFields(catalogDict).get("DSS");
  if (!raw || raw === "null") return empty;
  const ref = INDIRECT_REF_RE.exec(raw.trim());
  let dictText = raw;
  if (ref) {
    const objNum = Number(ref[1]);
    const gen = Number(ref[2]);
    const actualGen = generations.get(objNum);
    const body = objMap.get(objNum);
    if (body === undefined || (actualGen !== undefined && actualGen !== gen)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Cannot resolve existing /DSS dictionary for LTV merge.",
      );
    }
    dictText = body;
  }
  const fields = attachmentFields(editDictionary(dictText));
  const extras = new Map<string, string>();
  for (const [k, v] of fields) {
    if (k !== "Certs" && k !== "OCSPs" && k !== "CRLs") extras.set(k, v);
  }
  return {
    certs: readExistingDssArray(fields, "Certs", objMap, generations),
    ocsps: readExistingDssArray(fields, "OCSPs", objMap, generations),
    crls: readExistingDssArray(fields, "CRLs", objMap, generations),
    extras,
  };
}

export function buildDssDictionary(
  certRefs: string[],
  ocspRefs: string[],
  crlRefs: string[],
  extras?: ReadonlyMap<string, string>,
): string {
  const parts: string[] = [];
  if (extras) {
    for (const [k, v] of extras) parts.push(`/${k} ${v}`);
  }
  if (certRefs.length > 0) parts.push(`/Certs [${certRefs.join(" ")}]`);
  if (ocspRefs.length > 0) parts.push(`/OCSPs [${ocspRefs.join(" ")}]`);
  if (crlRefs.length > 0) parts.push(`/CRLs [${crlRefs.join(" ")}]`);
  return `<< ${parts.join(" ")} >>`;
}
