import type { PptxParsedPresentation } from "../../src/adapters/pptx/pptx-types.js";
import {
  diffJsonValues,
  formatParityDiffs,
  normalizeValue,
  type ParityDiff,
} from "../xlsx-wasm-parity/diff.js";

export { diffJsonValues, formatParityDiffs, type ParityDiff };

/** Converts a `PptxParsedPresentation` into deterministic JSON-serializable baseline data. */
export function normalizePresentationForBaseline(
  pres: PptxParsedPresentation,
): Record<string, unknown> {
  return normalizeValue(pres) as Record<string, unknown>;
}
