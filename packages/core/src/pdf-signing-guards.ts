import { VellumError, type VellumErrorCode } from "./errors.js";
import { bytesToHex } from "./pdf-crypto.js";
import type { TimestampDigestAlgorithm } from "./signature-ltv-checks.js";

export const DEFAULT_SIGNER_TIMEOUT_MS = 30_000;
export const DEFAULT_TSA_TIMEOUT_MS = 15_000;

export interface AsyncGuardOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  label: string;
  errorCode: VellumErrorCode;
}

/** Runs an async callback bounded by an optional timeout and `AbortSignal` without leaking listeners. */
export async function runWithAbortAndTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T> | T,
  options: AsyncGuardOptions,
): Promise<T> {
  const { timeoutMs, signal, label, errorCode } = options;
  if (signal?.aborted) {
    throw new VellumError(errorCode, `${label} was aborted.`, { details: { reason: "aborted" } });
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  let task: Promise<T>;
  try {
    task = Promise.resolve(fn(controller.signal));
  } catch (err) {
    task = Promise.reject(err);
  }
  // Prevent unhandled rejection warnings if timeout/abort settles the race first.
  task.catch(() => {});

  const guards: Promise<never>[] = [];
  if (signal) {
    guards.push(
      new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          controller.abort(signal.reason);
          reject(
            new VellumError(errorCode, `${label} was aborted.`, {
              details: { reason: "aborted" },
            }),
          );
        };
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    );
  }
  if (timeoutMs !== undefined && timeoutMs > 0) {
    guards.push(
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort(new Error("timeout"));
          reject(
            new VellumError(errorCode, `${label} timed out after ${timeoutMs}ms.`, {
              details: { reason: "timeout" },
            }),
          );
        }, timeoutMs);
      }),
    );
  }

  try {
    return guards.length > 0 ? await Promise.race([task, ...guards]) : await task;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Validates that external CMS/PKCS#7 or RFC 3161 signature bytes are non-empty,
 * start with an ASN.1 DER SEQUENCE tag (`0x30`), and have a well-formed length field.
 */
export function validateDerSignatureBytes(
  bytes: unknown,
  label: string,
  maxLength?: number,
): asserts bytes is Uint8Array {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw new VellumError("PAGE_OPERATION_FAILED", `${label} returned empty signature bytes.`);
  }
  if (maxLength !== undefined && bytes.length > maxLength) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Signature length (${bytes.length}) exceeds placeholderBytes (${maxLength}).`,
    );
  }
  if (bytes.length < 2 || bytes[0] !== 0x30) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `${label} returned malformed DER signature bytes (expected ASN.1 SEQUENCE).`,
    );
  }
  const lenByte = bytes[1] ?? 0;
  if (lenByte === 0xff || (lenByte > 0x84 && lenByte !== 0x80)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `${label} returned malformed DER signature length.`,
    );
  }
  if (lenByte < 0x80) {
    if (2 + lenByte !== bytes.length) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `${label} returned malformed DER signature bytes (length mismatch).`,
      );
    }
    return;
  }
  if (lenByte === 0x80) {
    if (bytes.length < 4 || bytes[bytes.length - 2] !== 0x00 || bytes[bytes.length - 1] !== 0x00) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `${label} returned unterminated BER signature bytes.`,
      );
    }
    return;
  }
  const numLenBytes = lenByte & 0x7f;
  if (bytes.length < 2 + numLenBytes) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `${label} returned truncated DER signature length header.`,
    );
  }
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Validates and normalizes an external PKCS#7 hex signature string. */
export function validatePkcs7HexSignature(rawHex: unknown, label: string): string {
  if (typeof rawHex !== "string") {
    throw new VellumError("ANNOTATION_FAILED", `${label} returned a non-string PKCS#7 signature.`);
  }
  const trimmed = rawHex.trim();
  if (trimmed.length === 0) {
    throw new VellumError("ANNOTATION_FAILED", `${label} returned an empty PKCS#7 signature.`);
  }
  if (trimmed.length < 4 || trimmed.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(trimmed)) {
    throw new VellumError(
      "ANNOTATION_FAILED",
      `${label} returned a malformed PKCS#7 hex signature.`,
    );
  }
  const bytes = hexToBytes(trimmed);
  try {
    validateDerSignatureBytes(bytes, label);
  } catch (err) {
    const message = err instanceof Error ? err.message : `${label} returned invalid DER signature.`;
    throw new VellumError("ANNOTATION_FAILED", message, { cause: err });
  }
  return trimmed;
}

interface DerTlv {
  tag: number;
  valueStart: number;
  end: number;
}

function readDerTlv(bytes: Uint8Array, offset: number, limit: number): DerTlv | null {
  if (offset + 2 > limit) return null;
  const tag = bytes[offset] ?? 0;
  const lenByte = bytes[offset + 1] ?? 0;
  if (lenByte < 0x80) {
    const valueStart = offset + 2;
    const end = valueStart + lenByte;
    return end <= limit ? { tag, valueStart, end } : null;
  }
  const numLenBytes = lenByte & 0x7f;
  if (numLenBytes === 0 || numLenBytes > 4 || offset + 2 + numLenBytes > limit) return null;
  let len = 0;
  for (let i = 0; i < numLenBytes; i++) {
    len = len * 256 + (bytes[offset + 2 + i] ?? 0);
  }
  const valueStart = offset + 2 + numLenBytes;
  const end = valueStart + len;
  return end <= limit ? { tag, valueStart, end } : null;
}

function readDerChildren(bytes: Uint8Array, tlv: DerTlv): DerTlv[] | null {
  const children: DerTlv[] = [];
  let cursor = tlv.valueStart;
  while (cursor < tlv.end) {
    const child = readDerTlv(bytes, cursor, tlv.end);
    if (!child) return null;
    children.push(child);
    cursor = child.end;
  }
  return children;
}

function bytesEqualHex(
  bytes: Uint8Array,
  start: number,
  end: number,
  expectedHex: string,
): boolean {
  if ((end - start) * 2 !== expectedHex.length) return false;
  return bytesToHex(bytes.subarray(start, end)) === expectedHex;
}

const OID_TST_INFO_HEX = "2a864886f70d0109100104";
const OID_HASH_ALGS: ReadonlyArray<readonly [string, TimestampDigestAlgorithm]> = [
  ["608648016503040201", "SHA-256"],
  ["608648016503040202", "SHA-384"],
  ["608648016503040203", "SHA-512"],
];

export interface Rfc3161MessageImprint {
  digestAlgorithm?: TimestampDigestAlgorithm;
  hashedMessageHex: string;
}

function readChildSequence(bytes: Uint8Array, tlv: DerTlv | null | undefined, expectedTag: number) {
  if (tlv?.tag !== expectedTag) return null;
  return readDerChildren(bytes, tlv);
}

function readWrappedTlv(bytes: Uint8Array, tlv: DerTlv | null | undefined, expectedTag: number) {
  if (tlv?.tag !== expectedTag) return null;
  return readDerTlv(bytes, tlv.valueStart, tlv.end);
}

function parseTstInfoImprint(tstInfoBytes: Uint8Array): Rfc3161MessageImprint | null {
  const tstRoot = readDerTlv(tstInfoBytes, 0, tstInfoBytes.length);
  const fields = readChildSequence(tstInfoBytes, tstRoot, 0x30);
  const imprintFields =
    fields && fields.length >= 3 ? readChildSequence(tstInfoBytes, fields[2], 0x30) : null;
  if (!imprintFields || imprintFields.length < 2) return null;
  const algChildren = readChildSequence(tstInfoBytes, imprintFields[0], 0x30);
  const hashedOctet = imprintFields[1];
  if (hashedOctet?.tag !== 0x04) return null;
  const algOid = algChildren?.[0];
  let digestAlgorithm: TimestampDigestAlgorithm | undefined;
  if (algOid?.tag === 0x06) {
    for (const [oidHex, alg] of OID_HASH_ALGS) {
      if (bytesEqualHex(tstInfoBytes, algOid.valueStart, algOid.end, oidHex)) {
        digestAlgorithm = alg;
        break;
      }
    }
  }
  const hashedMessageHex = bytesToHex(
    tstInfoBytes.subarray(hashedOctet.valueStart, hashedOctet.end),
  );
  return hashedMessageHex.length > 0 ? { digestAlgorithm, hashedMessageHex } : null;
}

/**
 * Extracts `TSTInfo.messageImprint` from a DER-encoded RFC 3161 `TimeStampToken`
 * (`ContentInfo` -> `SignedData` -> `encapContentInfo` with `id-ct-TSTInfo`).
 * Returns `null` for non-RFC-3161 DER stubs.
 */
export function extractRfc3161MessageImprint(tokenDer: Uint8Array): Rfc3161MessageImprint | null {
  const root = readDerTlv(tokenDer, 0, tokenDer.length);
  const ciChildren = readChildSequence(tokenDer, root, 0x30);
  const sd =
    ciChildren && ciChildren.length >= 2 ? readWrappedTlv(tokenDer, ciChildren[1], 0xa0) : null;
  const sdChildren = readChildSequence(tokenDer, sd, 0x30);
  const encapChildren =
    sdChildren && sdChildren.length >= 3 ? readChildSequence(tokenDer, sdChildren[2], 0x30) : null;
  const eContentType = encapChildren?.[0];
  if (
    eContentType?.tag !== 0x06 ||
    !bytesEqualHex(tokenDer, eContentType.valueStart, eContentType.end, OID_TST_INFO_HEX)
  ) {
    return null;
  }
  const octet = readWrappedTlv(tokenDer, encapChildren?.[1], 0xa0);
  if (octet?.tag !== 0x04) return null;
  return parseTstInfoImprint(tokenDer.subarray(octet.valueStart, octet.end));
}
