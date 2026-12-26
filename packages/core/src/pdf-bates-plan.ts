import { VellumError } from "./errors.js";
import { formatBatesNumber, hasBatesNumbering } from "./pdf-bates-helpers.js";
import type { BatesStampOptions } from "./pdf-bates-stamp.js";
import { MAX_PDF_PAGE_COUNT } from "./worker/render-limits.js";

export interface BatesNumberPlan {
  pageCount: number;
  /** The same numbering and template settings used for the single PDF. */
  options?: BatesStampOptions;
}

export interface BatesNumberLocation {
  /** One-based position in the supplied plan list, including unnumbered documents. */
  documentNumber: number;
  /** One-based position within the document. */
  pageNumber: number;
}

export interface BatesNumberDuplicate {
  label: string;
  locations: BatesNumberLocation[];
}

/**
 * Compare the exact labels that stamping would return in batesLabels (#1115).
 * Groups follow first occurrence. Every occurrence, including the first, is
 * reported in document and page order. No PDF is read or modified, so this
 * does not detect existing printed labels or missing glyphs.
 */
export function findDuplicateBatesNumbers(
  plans: readonly BatesNumberPlan[],
): BatesNumberDuplicate[] {
  const groups = new Map<string, BatesNumberLocation[]>();
  for (const [i, { pageCount, options = {} }] of plans.entries()) {
    if (!Number.isSafeInteger(pageCount) || pageCount < 0 || pageCount > MAX_PDF_PAGE_COUNT) {
      throw new VellumError("PAGE_OPERATION_FAILED", "Invalid page count for a Bates plan.", {
        details: { documentNumber: i + 1, limit: MAX_PDF_PAGE_COUNT },
      });
    }
    if (!hasBatesNumbering(options)) continue;
    for (let offset = 0; offset < pageCount; offset++) {
      const label = formatBatesNumber(offset, options);
      const location = { documentNumber: i + 1, pageNumber: offset + 1 };
      const locations = groups.get(label);
      if (locations) locations.push(location);
      else groups.set(label, [location]);
    }
  }

  const duplicates: BatesNumberDuplicate[] = [];
  for (const [label, locations] of groups) {
    if (locations.length > 1) duplicates.push({ label, locations });
  }
  return duplicates;
}
