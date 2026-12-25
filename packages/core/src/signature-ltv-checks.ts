import { bytesToHex, concatBytes } from "./pdf-crypto.js";
import type {
  PdfSignatureInfo,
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
  /** Optional timeout (ms) for revocation provider requests before returning `unknown` (#987). */
  revocationTimeoutMs?: number;
  /** When true, only signatures with `revocationStatus === "good"` remain verified (#987). */
  requireRevocationCheck?: boolean;
  /** Optional minimum RSA key bit length threshold for weak-key marking (default: 2048, #902). */
  minRsaKeyBits?: number;
  /** Optional minimum EC key bit length threshold for weak-key marking (default: 256, #902). */
  minEcKeyBits?: number;
}

/** Evaluates whether a certificate key meets configurable RSA/EC bit-length thresholds (#902). */
export function evaluateCertificateKeyStrength(
  cert: X509CertificateInfo | null | undefined,
  minRsaKeyBits = 2048,
  minEcKeyBits = 256,
): boolean {
  if (!cert || typeof cert.keyBits !== "number") return Boolean(cert?.weakKey);
  if (cert.keyAlgorithm === "RSA") return cert.keyBits < minRsaKeyBits;
  if (cert.keyAlgorithm === "EC") return cert.keyBits < minEcKeyBits;
  return Boolean(cert.weakKey);
}

export async function resolveRevocation(
  cert: X509CertificateInfo | null | undefined,
  options: LtvEnrichOptions,
): Promise<RevocationCheckResult | null> {
  if (!cert || !options.revocationProvider) {
    return null;
  }
  const timeoutMs = options.revocationTimeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const call = options.revocationProvider.checkRevocation(cert, options.issuerCert);
    if (timeoutMs !== undefined && timeoutMs > 0) {
      const timeoutPromise = new Promise<RevocationCheckResult>((resolve) => {
        timer = setTimeout(
          () => resolve({ status: "unknown", source: "none", reason: "provider_timeout" }),
          timeoutMs,
        );
      });
      return await Promise.race([call, timeoutPromise]);
    }
    return await call;
  } catch {
    return { status: "unknown", source: "none", reason: "provider_error" };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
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

export async function resolveTimestamp(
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
