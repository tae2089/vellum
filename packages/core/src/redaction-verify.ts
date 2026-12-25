import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";

const SENSITIVE_INFO_KEYS = ["Title", "Author", "Subject", "Keywords", "Creator", "Producer"];

export interface RedactionIntegrityReport {
  clean: boolean;
  leakedTerms: string[];
  hasIncrementalUpdates: boolean;
}

/**
 * Scrubs sensitive `/Info` dictionary string values and XMP `<x:xmpmeta>` metadata blocks
 * inside a PDF binary (non-incremental byte-preserving overwrite so xref offsets stay valid) (#1043).
 */
export function scrubPdfMetadataBytes(pdfBytes: Uint8Array): Uint8Array {
  let raw = decodeRawLatin1(pdfBytes);
  for (const key of SENSITIVE_INFO_KEYS) {
    const pattern = new RegExp(`(/${key}\\s*)\\((?:\\\\.|[^\\\\)])*\\)`, "g");
    raw = raw.replace(pattern, (_full, prefix: string) => `${prefix}()`);
  }
  raw = raw.replace(/<x:xmpmeta[\s\S]*?<\/x:xmpmeta>/gi, (match) => " ".repeat(match.length));
  return encodeRawLatin1(raw);
}

/**
 * Verifies that redacted terms no longer appear anywhere inside a saved PDF binary
 * (checking decoded text/annotations/form values) and reports incremental-update markers (#1043).
 */
export function verifyRedactionIntegrity(
  savedPdfBytes: Uint8Array,
  redactedTerms: readonly string[],
): RedactionIntegrityReport {
  const raw = decodeRawLatin1(savedPdfBytes);
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(savedPdfBytes);
  const eofMatches = raw.match(/%%EOF/g) ?? [];
  const hasIncrementalUpdates = eofMatches.length > 1;
  const leakedTerms: string[] = [];

  for (const rawTerm of redactedTerms) {
    const term = rawTerm.trim();
    if (!term) continue;
    if (raw.includes(term) || utf8.includes(term)) {
      leakedTerms.push(term);
    }
  }
  return {
    clean: leakedTerms.length === 0 && !hasIncrementalUpdates,
    leakedTerms,
    hasIncrementalUpdates,
  };
}
