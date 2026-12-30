import { VellumError } from "./errors.js";
import { bytesToHex, concatBytes } from "./pdf-crypto.js";
import {
  DEFAULT_TSA_TIMEOUT_MS,
  extractRfc3161MessageImprint,
  runWithAbortAndTimeout,
  validateDerSignatureBytes,
} from "./pdf-signing-guards.js";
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
  /** Optional echoed hex digest or RFC 3161 message imprint for verification against requested digest. */
  digestHex?: string;
  messageImprintHex?: string;
}

export interface TimestampRequestContext {
  signal?: AbortSignal;
}

export interface TimestampProvider {
  requestTimestamp(
    digestHex: string,
    digestAlgorithm: TimestampDigestAlgorithm,
    context?: TimestampRequestContext,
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
  /** Optional timeout (ms) for RFC 3161 TSA timestamp requests (default: 15000, #1329). */
  timestampTimeoutMs?: number;
  /** Optional AbortSignal to cancel TSA timestamp requests (#1329). */
  signal?: AbortSignal;
  /** When true, rejects TSA tokens that lack a verifiable digest match against the request (#1329). */
  requireTimestampDigestMatch?: boolean;
  /** Optional host verifier for cryptographic RFC 3161 token validation (#1329). */
  verifyTimestampToken?: (
    token: TimestampToken,
    expectedDigestHex: string,
    digestAlgorithm: TimestampDigestAlgorithm,
  ) => boolean;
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

function normalizeHex(value: string): string {
  return value.trim().toLowerCase();
}

function verifyTokenDerImprint(
  tokenDer: Uint8Array,
  expected: string,
  expectedAlg: TimestampDigestAlgorithm,
): { ok: true; matched: boolean } | { ok: false; error: string } {
  try {
    validateDerSignatureBytes(tokenDer, "TSA tokenDer");
  } catch {
    return { ok: false, error: "tsa_malformed_token" };
  }
  const imprint = extractRfc3161MessageImprint(tokenDer);
  if (!imprint) return { ok: true, matched: false };
  if (imprint.digestAlgorithm && imprint.digestAlgorithm !== expectedAlg) {
    return { ok: false, error: "tsa_digest_algorithm_mismatch" };
  }
  if (normalizeHex(imprint.hashedMessageHex) !== expected) {
    return { ok: false, error: "tsa_digest_mismatch" };
  }
  return { ok: true, matched: true };
}

function validateTokenShape(
  token: unknown,
  expectedAlg: TimestampDigestAlgorithm,
): { ok: true; token: TimestampToken } | { ok: false; error: string } {
  if (!token || typeof token !== "object") return { ok: false, error: "tsa_malformed_token" };
  const candidate = token as Partial<TimestampToken>;
  if (typeof candidate.genTime !== "string" || candidate.genTime.trim().length === 0) {
    return { ok: false, error: "tsa_missing_gentime" };
  }
  if (
    typeof candidate.digestAlgorithm !== "string" ||
    candidate.digestAlgorithm.toUpperCase() !== expectedAlg.toUpperCase()
  ) {
    return { ok: false, error: "tsa_digest_algorithm_mismatch" };
  }
  return { ok: true, token: candidate as TimestampToken };
}

export function validateTimestampTokenForDigest(
  token: unknown,
  expectedDigestHex: string,
  expectedAlg: TimestampDigestAlgorithm,
  options: Pick<LtvEnrichOptions, "requireTimestampDigestMatch" | "verifyTimestampToken"> = {},
): { valid: true; token: TimestampToken } | { valid: false; error: string } {
  const shaped = validateTokenShape(token, expectedAlg);
  if (!shaped.ok) return { valid: false, error: shaped.error };
  const candidate = shaped.token;
  const expected = normalizeHex(expectedDigestHex);
  let digestVerified = false;
  const echoed = candidate.messageImprintHex ?? candidate.digestHex;
  if (echoed !== undefined) {
    if (typeof echoed !== "string" || normalizeHex(echoed) !== expected) {
      return { valid: false, error: "tsa_digest_mismatch" };
    }
    digestVerified = true;
  }
  if (candidate.tokenDer !== undefined) {
    const der = verifyTokenDerImprint(candidate.tokenDer, expected, expectedAlg);
    if (!der.ok) return { valid: false, error: der.error };
    digestVerified = digestVerified || der.matched;
  }
  if (options.verifyTimestampToken) {
    if (!options.verifyTimestampToken(candidate, expected, expectedAlg)) {
      return { valid: false, error: "tsa_verification_failed" };
    }
    digestVerified = true;
  }
  if (options.requireTimestampDigestMatch && !digestVerified) {
    return { valid: false, error: "tsa_digest_unverified" };
  }
  return { valid: true, token: candidate };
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
    const provider = options.timestampProvider;
    const rawToken = await runWithAbortAndTimeout(
      (signal) => provider.requestTimestamp(digest.digestHex ?? "", alg, { signal }),
      {
        timeoutMs: options.timestampTimeoutMs ?? DEFAULT_TSA_TIMEOUT_MS,
        signal: options.signal,
        label: "TSA request",
        errorCode: "PAGE_OPERATION_FAILED",
      },
    );
    const checked = validateTimestampTokenForDigest(rawToken, digest.digestHex, alg, options);
    if (!checked.valid) return { token: null, error: checked.error };
    return { token: checked.token };
  } catch (err) {
    if (err instanceof VellumError) {
      if (err.details?.reason === "timeout") return { token: null, error: "tsa_timeout" };
      if (err.details?.reason === "aborted") return { token: null, error: "tsa_aborted" };
    }
    const reason = err instanceof Error ? err.message : "tsa_request_failed";
    return { token: null, error: reason };
  }
}
