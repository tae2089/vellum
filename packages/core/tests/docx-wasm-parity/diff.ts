import type { DocxParsedDocument } from "../../src/adapters/docx/docx-types.js";
import {
  diffJsonValues,
  formatParityDiffs,
  normalizeValue,
  type ParityDiff,
} from "../xlsx-wasm-parity/diff.js";

export { diffJsonValues, formatParityDiffs, type ParityDiff };

/** Converts a `DocxParsedDocument` into deterministic JSON-serializable baseline data. */
export function normalizeDocxForBaseline(doc: DocxParsedDocument): Record<string, unknown> {
  return JSON.parse(JSON.stringify(normalizeValue(doc))) as Record<string, unknown>;
}
