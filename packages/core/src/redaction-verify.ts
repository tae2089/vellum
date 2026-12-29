import { detectPdfEncryptionState, parseIndirectObjects } from "./pdf-object-parser.js";
import { parseAllPdfObjects } from "./pdf-objstm.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import {
  classifyIntegrityByLocation,
  type NonBodyLeak,
  type NonBodyUninspected,
} from "./redaction-verify-classify.js";
import { extractPdfVerificationText } from "./redaction-verify-stream.js";

export { scrubPdfMetadataBytes } from "./redaction-verify-metadata.js";
export type { NonBodyLeak, NonBodyUninspected };

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: false });

export type RedactionVerificationStatus = "clean" | "leaked" | "unverified";

export interface RedactionIntegrityReport {
  status: RedactionVerificationStatus;
  clean: boolean;
  leakedTerms: string[];
  hasIncrementalUpdates: boolean;
  unverifiedReasons: string[];
  inspectedStreams: number;
  uninspectedStreams: number;
  bodyLeakedTerms: string[];
  bodyUninspectedStreams: number;
  nonBodyLeaks: NonBodyLeak[];
  nonBodyUninspected: NonBodyUninspected[];
}

/**
 * Verifies that redacted terms no longer appear anywhere inside a saved PDF — inspecting raw
 * bytes, UTF-8 text, dictionary strings (literal/hex/UTF-16), decompressed streams
 * (`/FlateDecode`, `/ASCIIHexDecode`), `/ObjStm` payloads, `TJ` arrays, and `/ToUnicode` CMaps.
 * Reports `status: "unverified"` (with `clean: false`) whenever any region cannot be inspected
 * (encrypted, unknown structure, unsupported filter, failed inflate, unmapped CID font, or
 * incremental updates) (#1043, #1161).
 */
export function verifyRedactionIntegrity(
  savedPdfBytes: Uint8Array,
  redactedTerms: readonly string[],
): RedactionIntegrityReport {
  const raw = decodeRawLatin1(savedPdfBytes);
  const utf8 = UTF8_DECODER.decode(savedPdfBytes);
  const eofMatches = raw.match(/%%EOF/g) ?? [];
  const hasIncrementalUpdates = eofMatches.length > 1;
  const unverifiedReasons: string[] = [];

  const encState = detectPdfEncryptionState(savedPdfBytes);
  if (encState === "encrypted") {
    unverifiedReasons.push("Document is encrypted; contents could not be verified.");
  } else if (encState === "unknown") {
    unverifiedReasons.push("Document structure or encryption state could not be determined.");
  }
  if (hasIncrementalUpdates) {
    unverifiedReasons.push(
      "Document contains incremental updates (multiple %%EOF markers); earlier revisions may retain data.",
    );
  }

  const objects = encState === "encrypted" ? [] : parseIndirectObjects(savedPdfBytes);
  const extracted = extractPdfVerificationText(objects);
  unverifiedReasons.push(...extracted.unverifiedReasons);
  const classifiedObjects = encState === "encrypted" ? [] : parseAllPdfObjects(savedPdfBytes);
  const classified = classifyIntegrityByLocation(savedPdfBytes, classifiedObjects, redactedTerms);

  const haystack = [raw, utf8, ...extracted.corpus];
  const leakedTerms: string[] = [];
  for (const rawTerm of redactedTerms) {
    const term = rawTerm.trim();
    if (!term) continue;
    if (haystack.some((chunk) => chunk.includes(term))) {
      leakedTerms.push(term);
    }
  }

  const dedupedReasons = [...new Set(unverifiedReasons)];
  const hasUnverified =
    dedupedReasons.length > 0 || extracted.uninspectedStreams > 0 || hasIncrementalUpdates;
  const status: RedactionVerificationStatus =
    leakedTerms.length > 0 ? "leaked" : hasUnverified ? "unverified" : "clean";

  return {
    status,
    clean: status === "clean",
    leakedTerms,
    hasIncrementalUpdates,
    unverifiedReasons: dedupedReasons,
    inspectedStreams: extracted.inspectedStreams,
    uninspectedStreams: extracted.uninspectedStreams,
    bodyLeakedTerms: classified.bodyLeakedTerms,
    bodyUninspectedStreams: classified.bodyUninspectedStreams,
    nonBodyLeaks: classified.nonBodyLeaks,
    nonBodyUninspected: classified.nonBodyUninspected,
  };
}
