export interface SignatureVerifyOptions {
  /** SHA-256 hex fingerprints of trusted root CA certificates (#550). */
  trustedRootFingerprints?: string[];
  /** Optional UTC verification timestamp (`YYMMDDHHMMSSZ` or `YYYYMMDDHHMMSSZ`). */
  nowUtc?: string;
  /** Minimum accepted RSA key size in bits (default: `2048`, #902). */
  minRsaKeyBits?: number;
  /** Minimum accepted EC key size in bits (default: `256`, #902). */
  minEcKeyBits?: number;
  /** When true, signatures without confirmed revocation status are not marked verified (#987). */
  requireRevocationCheck?: boolean;
}

export interface X509CertificateInfo {
  serialHex: string;
  fingerprintSha256?: string;
  subjectCn: string | null;
  issuerCn: string | null;
  notBefore: string | null;
  notAfter: string | null;
  selfSigned: boolean;
  isCa: boolean;
  keyAlgorithm?: string | null;
  keyBits?: number | null;
  weakKey?: boolean;
}

export type RevocationStatus = "good" | "revoked" | "unknown" | "not_checked";
export type RevocationSource = "ocsp" | "crl" | "none";

export interface SignatureTimestampInfo {
  genTime: string;
  digestAlgorithm: string;
  policyOid?: string;
  serialHex?: string;
  tokenDer?: Uint8Array;
}

export interface PdfSignatureInfo {
  index: number;
  byteRange: [number, number, number, number];
  validByteRange: boolean;
  coversWholeDocument: boolean;
  hasPkcs7Payload: boolean;
  contentsByteLength: number;
  digestSha256: string | null;
  status: string;
  cryptographicallyVerified?: boolean;
  certificate?: X509CertificateInfo | null;
  chainStatus?: string;
  revocationStatus?: string;
  revocationSource?: RevocationSource;
  revocationReason?: string;
  timestampToken?: SignatureTimestampInfo | null;
  timestampError?: string;
  ltvEnabled?: boolean;
}

export interface PdfSignatureReport {
  hasSignatures: boolean;
  allValidStructure: boolean;
  allCryptographicallyVerified?: boolean;
  signatures: PdfSignatureInfo[];
}
